// 3a.js — FSM-2D ESM Bundle
// packages/fsm-2d/assets/asset-packs.js
var PACK_MAGIC = 1397968971;
async function streamAssetPack(url, onFile) {
  try {
    const response = await fetch(url);
    if (!response.ok || !response.body)
      throw new Error(`HTTP ${response.status}`);
    const reader = response.body.getReader();
    let buf = new Uint8Array(Number(response.headers.get("Content-Length")) || 1 << 20);
    let len = 0, index = null, base = 0, next = 0;
    for (;; ) {
      const { done, value } = await reader.read();
      if (done)
        break;
      if (len + value.length > buf.length) {
        const grown = new Uint8Array(Math.max(buf.length * 2, len + value.length));
        grown.set(buf.subarray(0, len));
        buf = grown;
      }
      buf.set(value, len);
      len += value.length;
      if (!index && len >= 12) {
        const head = new DataView(buf.buffer, 0, 12);
        if (head.getUint32(0) !== PACK_MAGIC || head.getUint32(4, true) !== 1) {
          throw new Error("Invalid SSPK v1 header");
        }
        const size = head.getUint32(8, true);
        if (len >= 12 + size) {
          index = JSON.parse(new TextDecoder().decode(buf.subarray(12, 12 + size)));
          base = 12 + size;
        }
      }
      while (index && next < index.length && base + index[next][1] + index[next][2] <= len) {
        const [path, offset, size] = index[next++];
        onFile(path, buf.subarray(base + offset, base + offset + size));
      }
    }
  } catch (error) {
    console.warn(`[3a/asset-packs] Pack fetch failed, falling back to individual files: ${url}`, error);
  }
}
function openAssetPack(url) {
  const slots = new Map;
  let ended = false;
  const slot = (path) => {
    let s = slots.get(path);
    if (!s) {
      s = {};
      s.promise = new Promise((resolve) => {
        s.resolve = resolve;
      });
      slots.set(path, s);
      if (ended)
        s.resolve(null);
    }
    return s;
  };
  streamAssetPack(url, (path, bytes) => slot(path).resolve(bytes)).then(() => {
    ended = true;
    for (const s of slots.values())
      s.resolve(null);
  });
  return (path) => slot(path).promise;
}
function loadImageWithFallback(entry, urls) {
  const { img } = entry;
  let i = 0;
  let retries = 0;
  img.onload = entry.settle;
  img.onerror = () => {
    if (i < urls.length - 1) {
      img.src = urls[++i];
      return;
    }
    if (retries === 2)
      return entry.settle?.();
    retries++;
    setTimeout(() => {
      if (entry.settle)
        img.src = `${urls[i]}?retry=${retries}`;
    }, 500 * retries);
  };
  img.src = urls[0];
}
// packages/fsm-2d/render/camera-2d.js
var EASE_2D = {
  linear: (t) => t,
  outQuint: (t) => 1 - (1 - t) ** 5,
  inQuint: (t) => t ** 5,
  outCubic: (t) => 1 - (1 - t) ** 3,
  outSine: (t) => Math.sin(t * Math.PI / 2),
  inSine: (t) => 1 - Math.cos(t * Math.PI / 2)
};
function smoothDamp(current, target, velocity, smoothTime, dt) {
  const omega = 2 / Math.max(smoothTime, 0.0001);
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity + omega * change) * dt;
  let v = (velocity - omega * temp) * decay;
  let out = target + (change + temp) * decay;
  if (target - current > 0 === out > target) {
    out = target;
    v = 0;
  }
  return [out, v];
}
function pickCameraLockArea(areas, rect, currentArea = null) {
  let best = null;
  for (const a of areas) {
    const [x0, x1, y0, y1] = a.trigger;
    if (rect.cx + rect.rx < x0 || rect.cx - rect.rx > x1 || rect.cy + rect.ry < y0 || rect.cy - rect.ry > y1)
      continue;
    if (!best || a.priority > best.priority || a.priority === best.priority && a === currentArea)
      best = a;
  }
  if (best)
    return best;
  if (currentArea && areas.includes(currentArea))
    return currentArea;
  return areas.reduce((m, a) => a.priority > m.priority ? a : m);
}
// packages/fsm-2d/render/arena-camera-2d.js
var DEFAULT_RIG = {
  dampTime: 0.2,
  dampTimeNormal: 0.2,
  dampTimeFalling: 0.03,
  dampTimeSlow: 0.5,
  dampTimeSlower: 0.75,
  slowTime: 0.25,
  sceneMin: [0, -Infinity]
};

class ArenaCamera2D {
  constructor({ pixelsPerUnit = 1, dampTime = 0.15, lock = "battle" } = {}) {
    this.pixelsPerUnit = pixelsPerUnit;
    this.dampTime = dampTime;
    this.lock = lock;
    this.arena = null;
    this.ux = 0;
    this.vx = 0;
    this.uy = 0;
    this.vy = 0;
    this.area = null;
    this.ty = 0;
    this.tvy = 0;
    this.tDampY = DEFAULT_RIG.dampTimeNormal;
    this.slowTimer = 0;
    this.heroY = 0;
    this.fallOffset = 0;
    this.falling = false;
    this.dampFalling = DEFAULT_RIG.dampTimeFalling;
    this.camX = 0;
    this.camY = 0;
  }
  configure(arena) {
    this.arena = arena || null;
    return this;
  }
  update(dt, {
    heroUx = 0,
    heroUy = 0,
    heroVy = 0,
    onGround = true,
    area = null,
    lockKey = this.lock,
    freeUx = null,
    snap = false
  } = {}) {
    const arena = this.arena;
    if (!arena)
      return this.result();
    const locks = arena.camLocks || {};
    const [lo, hi] = area ? area.cam : locks[lockKey] || [-Infinity, Infinity];
    const target = Math.max(lo, Math.min(hi, freeUx ?? heroUx));
    if (snap || !(dt > 0)) {
      this.ux = target;
      this.vx = 0;
    } else {
      [this.ux, this.vx] = smoothDamp(this.ux, target, this.vx, this.dampTime, dt);
    }
    this.camX = (this.ux - (arena.refCamX || 0)) * this.pixelsPerUnit;
    if (!area) {
      this.uy = arena.camY || 0;
      this.camY = 0;
      this.area = null;
      this.lock = lockKey;
      return this.result();
    }
    const rig = { ...DEFAULT_RIG, ...arena.cameraRig || {} };
    const sceneMinY = rig.sceneMin?.[1] ?? -Infinity;
    const clampY = (y, a = area) => Math.max(a.cam[2], Math.min(a.cam[3], y));
    if (snap || !(dt > 0)) {
      this.area = area;
      this.ty = this.uy = Math.max(sceneMinY, clampY(heroUy));
      this.tvy = this.vy = 0;
      this.tDampY = rig.dampTimeNormal;
      this.slowTimer = 0;
      this.fallOffset = 0;
      this.falling = false;
      this.dampFalling = rig.dampTimeFalling;
    } else {
      if (area !== this.area) {
        const now = clampY(heroUy + this.fallOffset);
        const before = this.area ? clampY(heroUy + this.fallOffset, this.area) : now;
        if (now !== before) {
          this.tDampY = Math.abs(before - now) > 9 ? rig.dampTimeSlower : rig.dampTimeSlow;
          this.slowTimer = rig.slowTime;
        }
        this.area = area;
      }
      if (this.slowTimer > 0)
        this.slowTimer -= dt;
      else if (this.tDampY > rig.dampTimeNormal)
        this.tDampY -= 0.4 * dt;
      else if (this.tDampY < rig.dampTimeNormal)
        this.tDampY = rig.dampTimeNormal;
      this.falling = !onGround && heroVy > 22 * this.pixelsPerUnit;
      this.fallOffset = this.falling ? Math.max(-1, this.fallOffset - 4 * dt) : 0;
      const dest = clampY(heroUy + this.fallOffset);
      const dy = heroUy - this.heroY;
      if (dy < -0.001 && this.ty > dest)
        this.ty = Math.max(dest, this.ty + dy);
      if (dy > 0.001 && this.ty < dest)
        this.ty = Math.min(dest, this.ty + dy);
      [this.ty, this.tvy] = smoothDamp(this.ty, dest, this.tvy, this.tDampY, dt);
      this.ty = Math.max(sceneMinY, this.ty);
      if (this.falling) {
        this.dampFalling = Math.max(0.03, this.dampFalling - dt / 10);
        [this.uy, this.vy] = smoothDamp(this.uy, this.ty, this.vy, this.dampFalling, dt);
      } else {
        [this.uy, this.vy] = smoothDamp(this.uy, this.ty, this.vy, rig.dampTime, dt);
        this.dampFalling = rig.dampTime;
      }
      this.uy = Math.max(sceneMinY, this.uy);
    }
    this.heroY = heroUy;
    this.lock = lockKey;
    this.camY = ((arena.camY || 0) - this.uy) * this.pixelsPerUnit;
    return this.result();
  }
  result() {
    return { ux: this.ux, uy: this.uy, camX: this.camX, camY: this.camY, area: this.area };
  }
}
// packages/fsm-2d/render/reanim-2d.js
var DEG2RAD = Math.PI / 180;

class ReanimPlayer {
  constructor(bank, reanimNameOrDef, opts = {}) {
    this.store = bank;
    if (typeof reanimNameOrDef === "string") {
      this.reanimName = reanimNameOrDef;
      this.def = bank.getReanimDef ? bank.getReanimDef(reanimNameOrDef) : bank.reanims?.[reanimNameOrDef];
    } else {
      this.reanimName = reanimNameOrDef?.name || "__inline__";
      this.def = reanimNameOrDef;
    }
    if (!this.def) {
      throw new Error(`Unknown reanim: ${this.reanimName}`);
    }
    this.fps = opts.fps || this.def.fps || 12;
    this.rate = opts.rate || 1;
    this.loop = opts.loop !== false;
    this.hiddenTracks = new Set(opts.hideTracks || []);
    this.onlyTracks = opts.onlyTracks ? new Set(opts.onlyTracks) : null;
    this.imageOverrides = new Map;
    this.tint = null;
    this.finished = false;
    this.animName = null;
    this.startFrame = 0;
    this.endFrame = Math.max(0, this.def.numFrames - 1);
    this.frameFloat = opts.randomPhase ? this.startFrame + Math.random() * Math.max(1, this.endFrame - this.startFrame) : this.startFrame;
    if (opts.anim) {
      this.play(opts.anim, { loop: this.loop, rate: this.rate, randomPhase: opts.randomPhase });
    }
  }
  setHidden(trackName, hidden = true) {
    if (hidden)
      this.hiddenTracks.add(trackName);
    else
      this.hiddenTracks.delete(trackName);
  }
  overrideImage(trackName, imageId) {
    if (!imageId)
      this.imageOverrides.delete(trackName);
    else
      this.imageOverrides.set(trackName, imageId);
  }
  hasAnim(animName) {
    return Boolean(this.def.anims && this.def.anims[animName]);
  }
  play(animName, { loop = true, rate = 1, randomPhase = false, forceRestart = false } = {}) {
    if (this.animName === animName && !forceRestart && !this.finished) {
      this.loop = loop;
      this.rate = rate;
      return;
    }
    this.animName = animName;
    this.loop = loop;
    this.rate = rate;
    this.finished = false;
    const range = this.def.anims?.[animName];
    if (range) {
      this.startFrame = range[0];
      this.endFrame = range[1];
    } else {
      this.startFrame = 0;
      this.endFrame = Math.max(0, this.def.numFrames - 1);
    }
    const span = Math.max(1, this.endFrame - this.startFrame);
    this.frameFloat = randomPhase ? this.startFrame + Math.random() * span : this.startFrame;
  }
  setFrameRange(startFrame, endFrame, { loop = true, rate = 1, randomPhase = false } = {}) {
    this.animName = "__custom__";
    this.startFrame = startFrame;
    this.endFrame = endFrame;
    this.loop = loop;
    this.rate = rate;
    this.finished = false;
    const span = Math.max(1, endFrame - startFrame);
    this.frameFloat = randomPhase ? startFrame + Math.random() * span : startFrame;
  }
  update(dt) {
    if (this.finished)
      return;
    const span = this.endFrame - this.startFrame;
    if (span <= 0) {
      this.frameFloat = this.startFrame;
      if (!this.loop)
        this.finished = true;
      return;
    }
    this.frameFloat += dt * this.fps * this.rate;
    if (this.frameFloat > this.endFrame) {
      if (this.loop) {
        const len = span + 0.999;
        this.frameFloat = this.startFrame + (this.frameFloat - this.startFrame) % len;
      } else {
        this.frameFloat = this.endFrame;
        this.finished = true;
      }
    }
  }
  draw(ctx, worldX, worldY, { scaleX = 1, scaleY = 1, alpha = 1 } = {}) {
    const f0 = Math.max(0, Math.min(this.def.numFrames - 1, Math.floor(this.frameFloat)));
    const f1 = Math.min(this.endFrame, f0 + 1);
    const frac = this.frameFloat - f0;
    ctx.save();
    ctx.translate(worldX, worldY);
    if (scaleX !== 1 || scaleY !== 1) {
      ctx.scale(scaleX, scaleY);
    }
    for (const tr of this.def.tracks) {
      if (!tr.hasImage)
        continue;
      if (this.hiddenTracks.has(tr.name))
        continue;
      if (this.onlyTracks && !this.onlyTracks.has(tr.name))
        continue;
      const k0 = tr.frames[f0];
      if (!k0)
        continue;
      let x = k0[0];
      let y = k0[1];
      let kx = k0[2];
      let ky = k0[3];
      let sx = k0[4];
      let sy = k0[5];
      let ka = k0[6];
      const imgId = this.imageOverrides.get(tr.name) || k0[7];
      if (!imgId || imgId === "__HIDE__")
        continue;
      const k1 = tr.frames[f1];
      if (k1 && f1 !== f0 && frac > 0) {
        x += (k1[0] - x) * frac;
        y += (k1[1] - y) * frac;
        let dkx = k1[2] - kx;
        if (dkx > 180)
          dkx -= 360;
        else if (dkx < -180)
          dkx += 360;
        let dky = k1[3] - ky;
        if (dky > 180)
          dky -= 360;
        else if (dky < -180)
          dky += 360;
        kx += dkx * frac;
        ky += dky * frac;
        sx += (k1[4] - sx) * frac;
        sy += (k1[5] - sy) * frac;
        ka += (k1[6] - ka) * frac;
      }
      const img = this.store.images?.get ? this.store.images.get(imgId) : this.store.images?.[imgId];
      if (!img)
        continue;
      const rkx = kx * DEG2RAD;
      const rky = ky * DEG2RAD;
      const a = sx * Math.cos(rkx);
      const b = sx * Math.sin(rkx);
      const c = -sy * Math.sin(rky);
      const d = sy * Math.cos(rky);
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha * ka));
      ctx.transform(a, b, c, d, x, y);
      ctx.drawImage(img, 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }
}
function renderReanimThumbnail(bank, config, width = 50, height = 56, createCanvas = null) {
  const c = createCanvas ? createCanvas(width, height) : document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d");
  const player = new ReanimPlayer(bank, config.reanim, {
    anim: config.thumbAnim || "anim_idle",
    hideTracks: config.hideTracks || []
  });
  if (config.thumbFrame !== undefined) {
    player.frameFloat = config.thumbFrame;
  }
  if (config.overrides) {
    for (const [tr, im] of Object.entries(config.overrides)) {
      player.overrideImage(tr, im);
    }
  }
  player.draw(ctx, config.thumbX ?? 8, config.thumbY ?? 8, {
    scaleX: config.thumbScale ?? 0.44,
    scaleY: config.thumbScale ?? 0.44
  });
  return c;
}
// packages/fsm-2d/audio/clip-voice.js
class ClipVoice {
  constructor(source, gain) {
    this.source = source;
    this.gain = gain;
    this.paused = false;
    this.ended = false;
    this.onended = null;
    source.onended = () => {
      this.ended = true;
      if (this.onended)
        this.onended();
    };
  }
  set loop(value) {
    this.source.loop = value;
  }
  pause() {
    if (this.paused || this.ended)
      return;
    this.paused = true;
    this.source.stop();
  }
  fade(volume, duration) {
    if (this.paused || this.ended)
      return;
    const param = this.gain.gain;
    const now = this.gain.context.currentTime;
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    param.linearRampToValueAtTime(Math.max(0, Math.min(1, volume)), now + duration);
  }
  setVolume(volume) {
    if (this.paused || this.ended)
      return;
    const param = this.gain.gain;
    param.cancelScheduledValues(this.gain.context.currentTime);
    param.value = Math.max(0, Math.min(1, volume));
  }
  stopFade(duration) {
    if (this.paused || this.ended)
      return;
    const param = this.gain.gain;
    const now = this.gain.context.currentTime;
    const from = param.value;
    const curve = new Float32Array(33);
    for (let i = 0;i < curve.length; i++) {
      const k = 1 - i / (curve.length - 1);
      curve[i] = from * k * k;
    }
    param.cancelScheduledValues(now);
    param.setValueCurveAtTime(curve, now, duration);
    this.source.stop(now + duration);
  }
}
// packages/fsm-2d/audio/synth-audio-bus.js
class SynthAudioBus {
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
    this.buffers = new Map;
    this._activeCounts = new Map;
    this._bgmSources = [];
    this.currentTrack = null;
  }
  ensureContext() {
    if (this.ctx) {
      if (this.ctx.state === "suspended")
        this.ctx.resume?.().catch(() => {});
      return this.ctx;
    }
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx)
      return null;
    this.ctx = new AudioCtx;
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
    if (!this.masterGain)
      return;
    const m = this.muted ? 0 : this.masterVolume;
    this.masterGain.gain.value = m;
    this.sfxGain.gain.value = this.sfxVolume;
    this.bgmGain.gain.value = this.bgmVolume;
  }
  setVolume({ master, sfx, bgm, muted } = {}) {
    if (master != null)
      this.masterVolume = Math.max(0, Math.min(1.5, master));
    if (sfx != null)
      this.sfxVolume = Math.max(0, Math.min(1.5, sfx));
    if (bgm != null)
      this.bgmVolume = Math.max(0, Math.min(1.5, bgm));
    if (muted != null)
      this.muted = !!muted;
    this._applyGains();
  }
  registerBuffer(name, audioBuffer) {
    this.buffers.set(name, audioBuffer);
  }
  async loadBuffer(name, url) {
    const ctx = this.ensureContext();
    if (!ctx)
      return null;
    const res = await fetch(url);
    if (!res.ok)
      throw new Error(`Audio fetch ${res.status}: ${url}`);
    const ab = await res.arrayBuffer();
    const buf = await ctx.decodeAudioData(ab);
    this.buffers.set(name, buf);
    return buf;
  }
  playBuffer(name, { volume = 1, rate = 1, jitter = 0, pan = 0 } = {}) {
    const buf = this.buffers.get(name);
    const ctx = this.ensureContext();
    if (!buf || !ctx)
      return false;
    const active = this._activeCounts.get(name) || 0;
    if (active >= this.maxVoicesPerCue)
      return false;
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
      if (cur <= 1)
        this._activeCounts.delete(name);
      else
        this._activeCounts.set(name, cur - 1);
    };
    src.start(0);
    return true;
  }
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
    if (fadeIn > 0)
      trackGain.gain.linearRampToValueAtTime(1, now + fadeIn);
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
      try {
        s.stop();
      } catch {}
    }
    this._bgmSources.length = 0;
    this.currentTrack = null;
  }
  playSynth(kind = "hit", { volume = 0.45, pitch = 1 } = {}) {
    const ctx = this.ensureContext();
    if (!ctx)
      return false;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const profiles = {
      slash: { type: "sawtooth", f0: 540, f1: 140, dur: 0.09 },
      hit: { type: "triangle", f0: 190, f1: 52, dur: 0.11 },
      parry: { type: "sine", f0: 1480, f1: 920, dur: 0.18 },
      jump: { type: "sine", f0: 220, f1: 480, dur: 0.1 },
      dash: { type: "sawtooth", f0: 320, f1: 95, dur: 0.13 },
      land: { type: "triangle", f0: 120, f1: 45, dur: 0.07 },
      ui: { type: "sine", f0: 660, f1: 880, dur: 0.06 }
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
// packages/fsm-2d/platformer/platformer-2d.js
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

class Platformer2DController {
  constructor(opts = {}) {
    this.x = opts.x ?? 0;
    this.y = opts.y ?? 0;
    this.vx = 0;
    this.vy = 0;
    this.facing = opts.facing ?? 1;
    this.halfW = opts.halfW ?? 14;
    this.height = opts.height ?? 68;
    this.runSpeed = opts.runSpeed ?? 415;
    this.sprintSpeed = opts.sprintSpeed ?? 560;
    this.groundAccel = opts.groundAccel ?? 3600;
    this.airAccel = opts.airAccel ?? 2400;
    this.gravity = opts.gravity ?? 2100;
    this.maxFallSpeed = opts.maxFallSpeed ?? 1500;
    this.wallSlideSpeed = opts.wallSlideSpeed ?? 220;
    this.jumpSpeed = opts.jumpSpeed ?? 930;
    this.doubleJumpSpeed = opts.doubleJumpSpeed ?? 840;
    this.jumpCutMultiplier = opts.jumpCutMultiplier ?? 0.45;
    this.coyoteDuration = opts.coyoteDuration ?? 0.1;
    this.jumpBufferDuration = opts.jumpBufferDuration ?? 0.12;
    this.maxAirJumps = opts.maxAirJumps ?? 1;
    this.dashSpeed = opts.dashSpeed ?? 1020;
    this.dashDuration = opts.dashDuration ?? 0.2;
    this.dashCooldown = opts.dashCooldown ?? 0.4;
    this.pogoBounceSpeed = opts.pogoBounceSpeed ?? 780;
    this.iFrameDuration = opts.iFrameDuration ?? 1.1;
    this.onGround = false;
    this.onWall = 0;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.airJumpsLeft = this.maxAirJumps;
    this.airDashAvailable = true;
    this.dashTimer = 0;
    this.dashCdTimer = 0;
    this.dashDir = 1;
    this.sprinting = false;
    this.invulnTimer = 0;
    this.recoilTimer = 0;
    this.recoilVx = 0;
    this.safePoint = { x: this.x, y: this.y };
    this.events = opts.events ?? null;
  }
  setSafePoint(x = this.x, y = this.y) {
    this.safePoint.x = x;
    this.safePoint.y = y;
  }
  respawnAtSafePoint({ invuln = true } = {}) {
    this.x = this.safePoint.x;
    this.y = this.safePoint.y;
    this.vx = 0;
    this.vy = 0;
    this.dashTimer = 0;
    this.recoilTimer = 0;
    this.sprinting = false;
    if (invuln)
      this.invulnTimer = this.iFrameDuration;
    this.events?.emit("platformer:respawn", { x: this.x, y: this.y });
  }
  queueJump() {
    this.jumpBufferTimer = this.jumpBufferDuration;
  }
  releaseJump() {
    if (this.vy < 0) {
      this.vy *= this.jumpCutMultiplier;
    }
  }
  triggerDash(dir = this.facing) {
    if (this.dashTimer > 0 || this.dashCdTimer > 0)
      return false;
    if (!this.onGround && !this.airDashAvailable)
      return false;
    this.dashDir = dir >= 0 ? 1 : -1;
    this.facing = this.dashDir;
    this.dashTimer = this.dashDuration;
    this.dashCdTimer = this.dashCooldown;
    this.vy = 0;
    this.vx = this.dashDir * this.dashSpeed;
    if (!this.onGround)
      this.airDashAvailable = false;
    this.events?.emit("platformer:dash", { dir: this.dashDir, airborne: !this.onGround });
    return true;
  }
  triggerPogo(bounceSpeed = this.pogoBounceSpeed) {
    this.vy = -Math.abs(bounceSpeed);
    this.onGround = false;
    this.dashTimer = 0;
    this.airDashAvailable = true;
    this.airJumpsLeft = this.maxAirJumps;
    this.events?.emit("platformer:pogo", { x: this.x, y: this.y });
  }
  applyRecoil(dir, speed = 340, duration = 0.12) {
    this.recoilVx = (dir >= 0 ? 1 : -1) * speed;
    this.recoilTimer = duration;
  }
  takeHit(fromX, { knockbackX = 420, knockbackY = -360, duration = 0.18, invuln = this.iFrameDuration } = {}) {
    if (this.invulnTimer > 0)
      return false;
    const dir = this.x >= fromX ? 1 : -1;
    this.dashTimer = 0;
    this.sprinting = false;
    this.recoilVx = dir * knockbackX;
    this.recoilTimer = duration;
    this.vy = knockbackY;
    this.onGround = false;
    this.invulnTimer = invuln;
    this.events?.emit("platformer:hit", { dir, x: this.x, y: this.y });
    return true;
  }
  get invulnerable() {
    return this.invulnTimer > 0;
  }
  step(dt, input = {}, arena = {}) {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const moveX = input.moveX ?? 0;
    const wallLeft = arena.wallLeft ?? -Infinity;
    const wallRight = arena.wallRight ?? Infinity;
    const ceilingY = arena.ceilingY ?? -Infinity;
    const floorY = arena.floorY ?? 0;
    const solidAt = arena.solidAt || (() => true);
    if (this.coyoteTimer > 0)
      this.coyoteTimer = Math.max(0, this.coyoteTimer - safeDt);
    if (this.jumpBufferTimer > 0)
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - safeDt);
    if (this.dashCdTimer > 0)
      this.dashCdTimer = Math.max(0, this.dashCdTimer - safeDt);
    if (this.invulnTimer > 0)
      this.invulnTimer = Math.max(0, this.invulnTimer - safeDt);
    if (this.recoilTimer > 0)
      this.recoilTimer = Math.max(0, this.recoilTimer - safeDt);
    if (input.jumpPressed)
      this.queueJump();
    if (input.jumpReleased)
      this.releaseJump();
    if (input.dashPressed)
      this.triggerDash(moveX !== 0 ? moveX : this.facing);
    if (this.dashTimer > 0) {
      this.dashTimer = Math.max(0, this.dashTimer - safeDt);
      this.vx = this.dashDir * this.dashSpeed;
      this.vy = 0;
      if (this.dashTimer === 0 && input.sprintHeld && this.onGround) {
        this.sprinting = true;
      }
    } else if (this.recoilTimer > 0) {
      this.vx = this.recoilVx;
      this.vy = Math.min(this.maxFallSpeed, this.vy + this.gravity * safeDt);
    } else {
      if (moveX !== 0) {
        this.facing = moveX > 0 ? 1 : -1;
      } else {
        this.sprinting = false;
      }
      const targetSpeed = (this.sprinting && this.onGround ? this.sprintSpeed : this.runSpeed) * moveX;
      const accel = this.onGround ? this.groundAccel : this.airAccel;
      const diff = targetSpeed - this.vx;
      const maxDelta = accel * safeDt;
      this.vx += clamp(diff, -maxDelta, maxDelta);
      if (this.jumpBufferTimer > 0) {
        if (this.onGround || this.coyoteTimer > 0) {
          this.vy = -this.jumpSpeed;
          this.onGround = false;
          this.coyoteTimer = 0;
          this.jumpBufferTimer = 0;
          this.events?.emit("platformer:jump", { kind: "ground" });
        } else if (this.onWall !== 0) {
          this.vy = -this.jumpSpeed * 0.94;
          this.vx = -this.onWall * this.runSpeed * 1.15;
          this.facing = -this.onWall;
          this.onWall = 0;
          this.jumpBufferTimer = 0;
          this.events?.emit("platformer:jump", { kind: "wall" });
        } else if (this.airJumpsLeft > 0) {
          this.airJumpsLeft--;
          this.vy = -this.doubleJumpSpeed;
          this.jumpBufferTimer = 0;
          this.events?.emit("platformer:jump", { kind: "double" });
        }
      }
      this.vy = Math.min(this.maxFallSpeed, this.vy + this.gravity * safeDt);
      if (!this.onGround && this.onWall !== 0 && moveX * this.onWall > 0 && this.vy > this.wallSlideSpeed) {
        this.vy = this.wallSlideSpeed;
      }
    }
    this.x += this.vx * safeDt;
    this.onWall = 0;
    if (this.x - this.halfW < wallLeft) {
      this.x = wallLeft + this.halfW;
      if (this.vx < 0)
        this.vx = 0;
      this.onWall = -1;
    } else if (this.x + this.halfW > wallRight) {
      this.x = wallRight - this.halfW;
      if (this.vx > 0)
        this.vx = 0;
      this.onWall = 1;
    }
    const prevY = this.y;
    this.y += this.vy * safeDt;
    if (this.y - this.height < ceilingY) {
      this.y = ceilingY + this.height;
      if (this.vy < 0)
        this.vy = 0;
    }
    const overSolid = solidAt(this.x) || solidAt(this.x - this.halfW * 0.6) || solidAt(this.x + this.halfW * 0.6);
    if (overSolid && this.vy >= 0 && prevY <= floorY + 4 && this.y >= floorY) {
      this.y = floorY;
      this.vy = 0;
      if (!this.onGround) {
        this.events?.emit("platformer:land", { x: this.x, y: this.y });
      }
      this.onGround = true;
      this.coyoteTimer = this.coyoteDuration;
      this.airJumpsLeft = this.maxAirJumps;
      this.airDashAvailable = true;
      if (solidAt(this.x - this.halfW) && solidAt(this.x + this.halfW)) {
        this.setSafePoint(this.x, this.y);
      }
    } else {
      this.onGround = false;
    }
    return this.snapshot();
  }
  resolve(dt, {
    floorY = 0,
    solidAt = () => true,
    wallLeft = -Infinity,
    wallRight = Infinity,
    ceilingY = -Infinity,
    ceilingAt = null,
    stepCeiling = false,
    cutsceneGravity = false,
    halfW = this.halfW,
    height = this.height
  } = {}) {
    const safeDt = Math.max(0, dt);
    const prevX = this.x;
    const prevY = this.y;
    const prevVy = this.vy;
    const wasOnGround = this.onGround;
    this.x += this.vx * safeDt;
    this.y += this.vy * safeDt;
    let hitWall = 0;
    if (this.x - halfW < wallLeft) {
      this.x = wallLeft + halfW;
      if (this.vx < 0)
        this.vx = 0;
      hitWall = -1;
    } else if (this.x + halfW > wallRight) {
      this.x = wallRight - halfW;
      if (this.vx > 0)
        this.vx = 0;
      hitWall = 1;
    }
    let hitCeiling = false;
    if (!cutsceneGravity) {
      let ceiling = ceilingAt ? ceilingAt(this.x) : ceilingY;
      if (stepCeiling && ceilingAt && this.y < ceiling) {
        if (prevY < ceiling && this.x !== prevX) {
          this.x = prevX;
          this.vx = 0;
          ceiling = ceilingAt(this.x);
        }
        if (this.y < ceiling) {
          this.y = ceiling;
          if (this.vy < 0)
            this.vy = 0;
          hitCeiling = true;
        }
      } else if (this.y < ceiling) {
        this.y = ceiling;
        if (this.vy < 0)
          this.vy = 0;
        hitCeiling = true;
      }
    }
    const overSolid = solidAt(this.x) || solidAt(this.x - halfW * 0.6) || solidAt(this.x + halfW * 0.6);
    let landed = false;
    if (overSolid && this.vy >= 0 && prevY <= floorY + 4 && this.y >= floorY) {
      this.y = floorY;
      this.vy = 0;
      landed = !wasOnGround;
      this.onGround = true;
      this.coyoteTimer = this.coyoteDuration;
      this.airJumpsLeft = this.maxAirJumps;
      this.airDashAvailable = true;
      if (landed)
        this.events?.emit("platformer:land", { x: this.x, y: this.y });
    } else {
      this.onGround = false;
    }
    this.onWall = hitWall;
    return {
      ...this.snapshot(),
      landed,
      wasOnGround,
      prevX,
      prevY,
      prevVy,
      hitWall,
      hitCeiling
    };
  }
  getBodyRect() {
    return {
      cx: this.x,
      cy: this.y - this.height * 0.5,
      rx: this.halfW,
      ry: this.height * 0.5,
      left: this.x - this.halfW,
      right: this.x + this.halfW,
      top: this.y - this.height,
      bottom: this.y
    };
  }
  snapshot() {
    return {
      x: this.x,
      y: this.y,
      vx: this.vx,
      vy: this.vy,
      facing: this.facing,
      onGround: this.onGround,
      onWall: this.onWall,
      dashing: this.dashTimer > 0,
      sprinting: this.sprinting,
      invulnerable: this.invulnTimer > 0
    };
  }
}
// packages/fsm-2d/platformer/dash-fsm-2d.js
class DashFSM2D {
  constructor({
    groundDuration = 0.1,
    airDuration = 0.02,
    downDuration = 0.25,
    groundSpeed = 1020,
    airSpeed = 1020,
    downSpeed = 1500,
    events = null
  } = {}) {
    this.groundDuration = groundDuration;
    this.airDuration = airDuration;
    this.downDuration = downDuration;
    this.groundSpeed = groundSpeed;
    this.airSpeed = airSpeed;
    this.downSpeed = downSpeed;
    this.events = events;
    this.kind = "none";
    this.dir = 1;
    this.timer = 0;
    this.duration = 0;
    this.vx = 0;
    this.vy = 0;
    this.finished = false;
  }
  get active() {
    return this.timer > 0 && this.kind !== "none";
  }
  trigger(kind = "ground", dir = 1, { duration = null, speed = null, downSpeed = null } = {}) {
    this.kind = kind;
    this.dir = dir >= 0 ? 1 : -1;
    this.timer = duration ?? (kind === "down" ? this.downDuration : kind === "air" ? this.airDuration : this.groundDuration);
    this.duration = this.timer;
    this.finished = false;
    this.vx = kind === "down" ? 0 : this.dir * (speed ?? (kind === "air" ? this.airSpeed : this.groundSpeed));
    this.vy = kind === "down" ? downSpeed ?? this.downSpeed : 0;
    this.events?.emit("dash:start", { kind: this.kind, dir: this.dir, duration: this.timer, vx: this.vx, vy: this.vy });
    return this;
  }
  update(dt) {
    const safeDt = Math.max(0, dt);
    const step = Math.min(safeDt, this.timer);
    if (this.timer > 0) {
      this.timer = Math.max(0, this.timer - safeDt);
      if (this.timer === 0) {
        this.finished = true;
        this.events?.emit("dash:end", { kind: this.kind, dir: this.dir, vx: this.vx, vy: this.vy });
      }
    }
    return {
      kind: this.kind,
      dir: this.dir,
      active: this.active,
      finished: this.finished,
      timer: this.timer,
      duration: this.duration,
      vx: this.vx,
      vy: this.vy,
      step
    };
  }
  cancel() {
    this.kind = "none";
    this.timer = 0;
    this.duration = 0;
    this.vx = 0;
    this.vy = 0;
    this.finished = false;
  }
}
// packages/fsm-2d/platformer/air-sprint-fsm-2d.js
class AirSprintFSM2D {
  constructor(host, {
    speed = 12 * 48,
    accelStep = 1.1 * 48,
    duration = 0.235,
    clipTime = 4 / 17,
    fallClampFrom = 10 * 48,
    fallClampTo = 30 * 48,
    fallClampTime = 1,
    attackCooldown = 0.1,
    gravity = 2100,
    maxFallSpeed = 1500,
    shortRay = 3 * 48
  } = {}) {
    this.host = host;
    this.speed = speed;
    this.accelStep = accelStep;
    this.duration = duration;
    this.clipTime = clipTime;
    this.fallClampFrom = fallClampFrom;
    this.fallClampTo = fallClampTo;
    this.fallClampTime = fallClampTime;
    this.attackCooldownTime = attackCooldown;
    this.gravity = gravity;
    this.maxFallSpeed = maxFallSpeed;
    this.shortRay = shortRay;
    this.state = null;
  }
  get active() {
    return !!this.state;
  }
  start({ target = null, attackCooldown = 0, sprintTimer = 0, forceShort = false, sound = null } = {}) {
    const h = this.host.hornet;
    h.gliding = false;
    h.gravityScale = 1;
    h.onWall = 0;
    h.dashAnimTimer = 0;
    h.extraAirVx = 0;
    h.exitAnim = null;
    const state = {
      phase: "start",
      time: 0,
      wait: 0,
      clip: "",
      clipTime: 0,
      vx: h.vx,
      target: target ?? h.facing * this.speed,
      attackCooldown,
      sprintTimer,
      sound,
      forceShort
    };
    this.state = state;
    h.airSprint = state;
    this._enterStart();
    return state;
  }
  _accelerate(vx, target, step) {
    return vx > target ? Math.max(target, vx - step) : Math.min(target, vx + step);
  }
  _enterStart() {
    const s = this.state;
    const h = this.host.hornet;
    s.phase = "start";
    s.time = 0;
    s.attackCooldown = Math.max(this.attackCooldownTime, s.attackCooldown);
    const clip = s.forceShort || this.host.terrainBelow(this.shortRay) ? "sprint_air_short" : "sprint_air";
    if (clip !== s.clip || clip === "sprint_air" && s.clipTime >= this.clipTime) {
      s.clip = clip;
      s.clipTime = 0;
      this.host.onClip(clip);
    }
    s.vx = this._accelerate(h.vx, s.target, this.accelStep);
    h.vx = s.vx;
    h.vy = Math.min(h.vy, this.fallClampFrom);
  }
  _enterLoop() {
    const s = this.state;
    const h = this.host.hornet;
    s.phase = "loop";
    s.time = 0;
    if (s.clip !== "sprint_air_loop") {
      s.clip = "sprint_air_loop";
      s.clipTime = 0;
      this.host.onClip(s.clip);
    }
    s.vx = this._accelerate(h.vx, s.target, this.accelStep);
    h.vx = s.vx;
    if (!this.host.input.held("KeyC"))
      this.end();
  }
  update(dt) {
    const s = this.state;
    if (!s)
      return;
    const h = this.host.hornet;
    if (s.phase === "restart" || s.phase === "toLoop") {
      h.vy = Math.min(h.vy + this.gravity * dt, this.maxFallSpeed);
      if (s.wait-- > 0)
        return;
      if (s.phase === "restart")
        this._enterStart();
      else
        this._enterLoop();
      return;
    }
    s.time += dt;
    s.clipTime += dt;
    s.vx = this._accelerate(s.vx, s.target, this.accelStep * 50 * dt);
    h.vx = s.vx;
    const fallClamp = s.phase === "start" ? this.fallClampFrom + (this.fallClampTo - this.fallClampFrom) * Math.min(1, s.time / this.fallClampTime) : this.maxFallSpeed;
    h.vy = Math.min(h.vy + this.gravity * dt, fallClamp);
    if (s.phase === "start" && (s.time >= this.duration || s.clip === "sprint_air" && s.clipTime >= this.clipTime)) {
      this._enterLoop();
      return;
    }
    if (s.phase === "loop" && !this.host.input.held("KeyC")) {
      this.end();
      return;
    }
    s.attackCooldown = Math.max(0, s.attackCooldown - dt);
    if (s.attackCooldown === 0 && this.host.consumeAttack()) {
      this.attack();
    }
  }
  end(extraVx = 0) {
    const s = this.state;
    if (!s)
      return;
    this.state = null;
    this.host.hornet.airSprint = null;
    if (s.sound)
      s.sound.pause();
    this.host.onEnd(extraVx);
  }
  cancel() {
    this.state = null;
    this.host.hornet.airSprint = null;
  }
  dashPressed() {
    const s = this.state;
    if (!s || s.phase !== "start")
      return;
    if (this.host.hornet.dashCooldown <= 0) {
      this.end();
      this.host.heroDash();
    } else {
      s.phase = "restart";
      s.wait = 1;
    }
  }
  jumpPressed() {
    const s = this.state;
    if (!s || s.phase !== "start" && s.phase !== "loop")
      return;
    if (this.host.approachingSolidGround()) {
      this.host.queueJump();
      if (s.phase === "start") {
        s.phase = "toLoop";
        s.wait = 1;
      }
      return;
    }
    this.end();
    this.host.heroJumpPressed();
  }
  attack() {
    this.end(this.host.hornet.vx);
    this.host.hornet.attackCooldown = 0;
    this.host.performAttack();
  }
  contacts() {
    const s = this.state;
    if (!s || s.phase !== "start" && s.phase !== "loop")
      return;
    const h = this.host.hornet;
    if (h.onGround) {
      if (this.host.input.held("KeyC")) {
        if (s.sound)
          s.sound.pause();
        this.state = null;
        h.airSprint = null;
        this.host.startGroundSprint(null, s.attackCooldown, s.sprintTimer);
      } else {
        this.end();
        this.host.setExitAnimToIdle();
      }
      return;
    }
    const wall = this.host.wallAt();
    if (wall === 0)
      return;
    if (s.phase === "loop") {
      this.end();
    } else if (wall === h.facing) {
      this.end();
      h.dashAvailable = true;
      h.dashCooldown = 0;
      h.jumpsLeft = 1;
    }
  }
}
// packages/fsm-2d/platformer/ground-sprint-fsm-2d.js
class GroundSprintFSM2D {
  constructor(host, {
    speed = 17.5 * 48,
    startSpeed = 28 * 48,
    maxSpeed = 40 * 48,
    nudge = 0.05 * 48,
    accelStep = 1.1 * 48,
    grace = 0.3,
    bonkTime = 0.35,
    skidDecel = 0.85,
    skidDecelMoving = 0.95,
    turnDecel = 0.9,
    bonkDecel = 0.9,
    gravity = 2100,
    maxFallSpeed = 1500
  } = {}) {
    this.host = host;
    this.speed = speed;
    this.startSpeed = startSpeed;
    this.maxSpeed = maxSpeed;
    this.nudge = nudge;
    this.accelStep = accelStep;
    this.grace = grace;
    this.bonkTime = bonkTime;
    this.skidDecel = skidDecel;
    this.skidDecelMoving = skidDecelMoving;
    this.turnDecel = turnDecel;
    this.bonkDecel = bonkDecel;
    this.gravity = gravity;
    this.maxFallSpeed = maxFallSpeed;
    this.state = null;
  }
  get active() {
    return !!this.state;
  }
  clear() {
    this.state = null;
  }
  start(startSpeed, attackCooldown = 0, sprintTimer = 0) {
    const h = this.host.hornet;
    h.gliding = false;
    h.gravityScale = 1;
    h.onWall = 0;
    h.dashAnimTimer = 0;
    h.extraAirVx = 0;
    h.exitAnim = null;
    h.jumpingFromInput = false;
    this.host.endShuttlecock(false);
    if (startSpeed !== null) {
      h.vx = h.facing * startSpeed;
      h.vy = 0;
    }
    const s = {
      phase: "run",
      time: 0,
      clip: "",
      clipTime: 0,
      target: 0,
      sprintTimer,
      attackCooldown,
      didSkid: false,
      altTimer: 0,
      attack: null,
      isSprinting: true
    };
    this.state = s;
    h.groundSprint = s;
    this.enterRun();
    return s;
  }
  setClip(clip, restart = false) {
    const s = this.state;
    if (!s || clip === s.clip && !restart)
      return;
    s.clip = clip;
    s.clipTime = 0;
    this.host.onClip(clip);
  }
  clipDone() {
    const s = this.state;
    return this.host.clipDone(s.clip, s.clipTime);
  }
  enterRun() {
    const s = this.state;
    const h = this.host.hornet;
    s.phase = "run";
    s.time = 0;
    s.attack = null;
    h.x += h.facing * this.nudge;
    s.target = h.facing * this.speed;
    this.setClip("rush");
    this.accelerate(this.accelStep);
    this.runListen(0);
  }
  runListen(dt) {
    const s = this.state;
    const h = this.host.hornet;
    const input = this.host.input;
    if (!input.held("KeyC")) {
      this.skid();
      return;
    }
    s.attackCooldown = Math.max(0, s.attackCooldown - dt);
    if (s.attackCooldown === 0 && this.host.consumeAttack()) {
      this.host.startSprintAttack(s);
      return;
    }
    if (this.host.consumeJump()) {
      s.phase = "jumpAntic";
      s.time = 0;
      s.altTimer = 0;
      this.host.audio.playVoiceTable("grunt");
      this.setClip("shuttlecock_antic", true);
      return;
    }
    const left = input.held("ArrowLeft") && !this.host.blocked();
    const right = input.held("ArrowRight") && !this.host.blocked();
    if (h.facing > 0 && left && !right || h.facing < 0 && right && !left) {
      s.altTimer = 0;
      this.turn();
    }
  }
  accelerate(step) {
    const h = this.host.hornet;
    const s = this.state;
    h.vx = Math.max(-this.maxSpeed, Math.min(this.maxSpeed, h.vx > s.target ? Math.max(s.target, h.vx - step) : Math.min(s.target, h.vx + step)));
  }
  decelerate(factor, dt) {
    const h = this.host.hornet;
    h.vx *= Math.pow(factor, 50 * dt);
    if (Math.abs(h.vx) < 0.001 * 48)
      h.vx = 0;
  }
  skidFactor() {
    const h = this.host.hornet;
    const forward = h.facing > 0 ? this.host.input.held("ArrowRight") : this.host.input.held("ArrowLeft");
    return forward ? this.skidDecelMoving : this.skidDecel;
  }
  skid() {
    const s = this.state;
    this.host.audio.playSprintSlide(0.95 + Math.random() * 0.1);
    s.isSprinting = false;
    if (s.sprintTimer <= this.grace) {
      this.host.end("toIdle");
      return;
    }
    s.phase = "skid1";
    s.time = 0;
    s.didSkid = true;
    this.setClip("skid_end_1", true);
    this.host.hornet.vx *= this.skidFactor();
  }
  turn() {
    const s = this.state;
    const h = this.host.hornet;
    s.phase = "turn";
    s.time = 0;
    this.host.audio.playSprintSlide(1.25 + Math.random() * 0.15);
    this.setClip("sprint_turn", true);
    h.facing = -h.facing;
    h.vx *= this.turnDecel;
  }
  turnEnd() {
    this.state.sprintTimer = this.grace;
    this.enterRun();
  }
  bonk(fromAttack) {
    const s = this.state;
    this.host.bonkEffects(!!fromAttack);
    s.phase = "bonk";
    s.time = 0;
    s.attack = null;
    this.setClip("sprint_bonk", true);
    this.host.hornet.vx = -2 * this.host.hornet.facing * this.speed * this.bonkDecel;
  }
  update(dt) {
    const s = this.state;
    if (!s)
      return;
    const h = this.host.hornet;
    s.time += dt;
    s.clipTime += dt;
    if (!(s.attack && s.attack.noGravity)) {
      h.vy = Math.min(h.vy + this.gravity * dt, this.maxFallSpeed);
    }
    if (s.phase === "run") {
      s.sprintTimer += dt;
      s.altTimer -= dt;
      this.accelerate(this.accelStep * 50 * dt);
      this.runListen(dt);
      return;
    }
    if (s.phase === "turn") {
      this.decelerate(this.turnDecel, dt);
      s.attackCooldown = Math.max(0, s.attackCooldown - dt);
      if (s.attackCooldown === 0 && this.host.consumeAttack()) {
        this.host.startSprintAttack(s);
        return;
      }
      if (this.clipDone())
        this.turnEnd();
      return;
    }
    if (s.phase === "skid1" || s.phase === "skid2") {
      this.decelerate(this.skidFactor(), dt);
      if (this.host.consumeJump()) {
        this.host.end("normal");
        this.host.heroJumpPressed();
        return;
      }
      if (this.clipDone()) {
        if (s.phase === "skid1") {
          s.phase = "skid2";
          s.time = 0;
          this.setClip("skid_end_2", true);
          h.vx *= this.skidFactor();
        } else {
          this.host.end("normal");
        }
      }
      return;
    }
    if (s.phase === "jumpAntic") {
      if (this.clipDone()) {
        this.host.end("normal");
        this.host.startShuttlecockJump();
      }
      return;
    }
    if (s.phase === "bonk") {
      this.decelerate(this.bonkDecel, dt);
      if (this.clipDone())
        this.host.end("toIdle");
      return;
    }
    if (s.phase === "attack")
      this.host.updateSprintAttack(s, dt);
  }
  contacts() {
    const s = this.state;
    if (!s)
      return;
    const h = this.host.hornet;
    if (s.phase === "run") {
      if (!h.onGround) {
        this.host.startAirSprintFromGround(s);
        return;
      }
      if (this.host.wallAtFacing()) {
        if (s.sprintTimer > this.bonkTime)
          this.bonk(false);
        else {
          h.vx = 0;
          this.host.end("toIdle");
        }
      }
      return;
    }
    if (s.phase === "turn" && !h.onGround) {
      this.turnEnd();
      return;
    }
    if ((s.phase === "skid1" || s.phase === "skid2") && !h.onGround) {
      this.host.end("normal");
      return;
    }
    if (s.phase === "attack")
      this.host.sprintAttackContacts(s);
  }
  end(kind, extraVx = 0) {
    if (!this.state)
      return;
    this.state = null;
    this.host.end(kind, extraVx);
  }
  cancel() {
    if (!this.state)
      return;
    const s = this.state;
    this.state = null;
    this.host.cancel(s);
  }
  jumpPressed() {
    const s = this.state;
    if (!s)
      return;
    if (s.phase === "turn")
      this.host.backflip(s);
    else if (this.host.wandererRecoilListening(s))
      s.attack.data.jumpPressed = true;
    else
      this.host.queueJump();
  }
  attackPressed() {
    const s = this.state;
    if (!s)
      return;
    if (s.phase === "skid1" || s.phase === "skid2") {
      if (s.phase === "skid1" && (this.host.input.held("ArrowLeft") || this.host.input.held("ArrowRight"))) {
        this.host.startSprintAttack(s);
        return;
      }
      this.host.end("normal", this.host.hornet.vx);
      this.host.hornet.attackCooldown = 0;
      this.host.performAttack();
      return;
    }
    if (this.host.wandererRecoilListening(s))
      s.attack.data.attackPressed = true;
    else
      this.host.queueAttack();
  }
  toolPressed() {
    const s = this.state;
    if (!s || s.phase !== "skid1" && s.phase !== "skid2")
      return false;
    this.host.end("normal", this.host.hornet.vx);
    return true;
  }
}
// packages/fsm-2d/platformer/wall-slide-fsm-2d.js
class WallSlideFSM2D {
  constructor({
    stickTime = 0.15,
    slideGravity = 24 * 48,
    maxFallSpeed = 1500,
    wallJumpSpeed = 25 * 48,
    lockTime = 15 / 50,
    walkSpeed = 12 * 48
  } = {}) {
    this.stickTime = stickTime;
    this.slideGravity = slideGravity;
    this.maxFallSpeed = maxFallSpeed;
    this.wallJumpSpeed = wallJumpSpeed;
    this.lockTime = lockTime;
    this.walkSpeed = walkSpeed;
    this.onWall = 0;
    this.stickTimer = 0;
    this.jumpTimer = 0;
    this.jumpDir = 0;
    this.jumpTargetSpeed = walkSpeed;
  }
  get wallSliding() {
    return this.onWall !== 0 && this.stickTimer <= 0;
  }
  contact(dir) {
    if (!dir) {
      this.onWall = 0;
      this.stickTimer = 0;
      return;
    }
    if (this.onWall === 0)
      this.stickTimer = this.stickTime;
    this.onWall = dir;
  }
  leave() {
    this.onWall = 0;
    this.stickTimer = 0;
  }
  reset() {
    this.onWall = 0;
    this.stickTimer = 0;
    this.jumpTimer = 0;
    this.jumpDir = 0;
    this.jumpTargetSpeed = this.walkSpeed;
  }
  update(dt, { vy = 0, onGround = true } = {}) {
    if (this.jumpTimer > 0)
      this.jumpTimer = Math.max(0, this.jumpTimer - dt);
    if (onGround) {
      this.stickTimer = 0;
      return { onWall: this.onWall, stickTimer: this.stickTimer, jumpTimer: this.jumpTimer, vy };
    }
    if (this.onWall !== 0 && vy >= 0) {
      if (this.stickTimer > 0) {
        this.stickTimer = Math.max(0, this.stickTimer - dt);
        vy = 0;
      } else {
        vy = Math.min(vy + this.slideGravity * dt, this.maxFallSpeed);
      }
    }
    return { onWall: this.onWall, stickTimer: this.stickTimer, jumpTimer: this.jumpTimer, vy };
  }
  jump() {
    if (this.onWall === 0)
      return false;
    this.jumpDir = -this.onWall;
    this.jumpTimer = this.lockTime;
    this.jumpTargetSpeed = this.walkSpeed;
    this.stickTimer = 0;
    return true;
  }
  cancelJump() {
    this.jumpTimer = 0;
  }
  jumpVx() {
    if (this.jumpTimer <= 0)
      return 0;
    const ratio = this.jumpTimer / this.lockTime;
    return this.jumpDir * (this.jumpTargetSpeed + (this.wallJumpSpeed - this.jumpTargetSpeed) * ratio);
  }
}
// packages/fsm-2d/platformer/charge-slash-fsm-2d.js
class ChargeSlashFSM2D {
  constructor() {
    this.crestId = "hunter";
    this.elapsed = -1;
    this.effectStart = 0;
    this.commitAt = -1;
    this.nextLoopAt = -1;
    this.endAt = 0;
    this.chainCount = 0;
    this.queued = false;
    this.braked = false;
    this.hitSets = [];
    this.hitTicks = [];
  }
  get active() {
    return this.elapsed >= 0;
  }
  start(crestId, source) {
    this.crestId = crestId;
    this.elapsed = 0;
    this.effectStart = source.effectTrigger;
    this.commitAt = crestId === "witch" ? (source.actorFrameCount - 1) / source.actorFps : -1;
    this.nextLoopAt = -1;
    this.endAt = source.totalDuration || Math.max(source.actorFrameCount / source.actorFps, source.effectTrigger + (source.effectDuration ?? source.effectFrameCount / source.effectFps));
    this.chainCount = 1;
    this.queued = false;
    this.braked = false;
    this.hitSets = source.windows.map(() => new Set);
    this.hitTicks = source.windows.map(() => -1);
    return this;
  }
  reset() {
    this.elapsed = -1;
    this.queued = false;
    this.braked = false;
    this.chainCount = 0;
    this.commitAt = -1;
    this.nextLoopAt = -1;
    this.endAt = 0;
    this.hitSets = [];
    this.hitTicks = [];
  }
  queue() {
    this.queued = true;
  }
  markBraked() {
    this.braked = true;
  }
  sync(hornet) {
    hornet.chargeSlashElapsed = this.elapsed;
    hornet.chargeSlashCrestId = this.crestId;
    hornet.chargeSlashHitSets = this.hitSets;
    hornet.chargeSlashHitTicks = this.hitTicks;
    hornet.chargeSlashBraked = this.braked;
    hornet.chargeSlashEffectStart = this.effectStart;
    hornet.chargeSlashCommitAt = this.commitAt;
    hornet.chargeSlashNextLoopAt = this.nextLoopAt;
    hornet.chargeSlashEndAt = this.endAt;
    hornet.chargeSlashChainCount = this.chainCount;
    hornet.chargeSlashQueued = this.queued;
  }
  update(dt, source) {
    if (this.elapsed < 0)
      return { active: false, elapsed: -1 };
    const previousElapsed = this.elapsed;
    this.elapsed += dt;
    let witchLoop = false;
    let witchChain = false;
    if (this.crestId === "witch") {
      if (this.nextLoopAt >= 0 && this.elapsed >= this.nextLoopAt) {
        this.effectStart = this.nextLoopAt;
        this.nextLoopAt = -1;
        this.chainCount++;
        this.hitSets = source.windows.map(() => new Set);
        this.hitTicks = source.windows.map(() => -1);
        witchLoop = true;
      }
      if (this.commitAt >= 0 && this.elapsed >= this.commitAt) {
        const commitAt = this.commitAt;
        this.commitAt = -1;
        if (this.queued && this.chainCount < (source.maxChain ?? Infinity)) {
          this.queued = false;
          witchChain = true;
          this.nextLoopAt = commitAt + source.loopEventFrame / source.loopFps;
          this.commitAt = commitAt + source.loopFrameCount / source.loopFps;
          this.endAt = Math.max(this.endAt, this.nextLoopAt + source.effectDuration);
        } else {
          this.queued = false;
        }
      }
    }
    const leap = !!source.leapTrigger && previousElapsed < source.leapTrigger && this.elapsed >= source.leapTrigger;
    const effect = previousElapsed < source.effectTrigger && this.elapsed >= source.effectTrigger;
    const effectTime = this.elapsed - this.effectStart;
    const windows = [];
    if (effectTime >= 0) {
      for (let i = 0;i < source.windows.length; i++) {
        const window = source.windows[i];
        if (effectTime < window.open || effectTime >= window.close)
          continue;
        if (window.hitInterval) {
          const tick = Math.floor((effectTime - window.open) / window.hitInterval);
          if (tick !== this.hitTicks[i]) {
            this.hitTicks[i] = tick;
            this.hitSets[i].clear();
          }
        }
        windows.push({ index: i, window, effectTime, hitSet: this.hitSets[i] });
      }
    }
    const ended = this.elapsed >= this.endAt;
    if (ended)
      this.elapsed = -1;
    return {
      active: true,
      previousElapsed,
      elapsed: this.elapsed,
      leap,
      effect,
      witchLoop,
      witchChain,
      windows,
      braked: this.braked,
      ended
    };
  }
}
// packages/fsm-2d/platformer/air-move-fsm-2d.js
class AirMoveFSM2D {
  constructor({
    jumpRiseTime = 8 / 50,
    doubleJumpWindup = 4 / 50,
    doubleJumpRise = 4 / 50,
    doubleJumpSpeed = 18.6 * 48 * 1.1,
    glideGravityScale = 0.1,
    glideRestore = 5,
    shuttlecockDecay = 5
  } = {}) {
    this.jumpRiseTime = jumpRiseTime;
    this.doubleJumpWindup = doubleJumpWindup;
    this.doubleJumpRise = doubleJumpRise;
    this.doubleJumpSpeed = doubleJumpSpeed;
    this.glideGravityScale = glideGravityScale;
    this.glideRestore = glideRestore;
    this.shuttlecockDecay = shuttlecockDecay;
  }
  groundJump(h, speed) {
    h.jumpingFromInput = true;
    h.jumpVelocity = speed;
    h.jumpRiseTimer = this.jumpRiseTime;
    h.jumpHoldTimer = 0;
    h.glidePrimed = false;
  }
  startJump(h, speed, minHold = h.jumpMinHoldTime) {
    h.jumpingFromInput = true;
    h.jumpVelocity = speed;
    h.jumpRiseTimer = this.jumpRiseTime;
    h.jumpHoldTimer = 0;
    h.jumpMinHoldTime = minHold;
    h.glidePrimed = false;
  }
  doubleJump(h) {
    h.jumpsLeft--;
    h.jumpingFromInput = false;
    h.jumpRiseTimer = 0;
    h.doubleJumpWindupTimer = this.doubleJumpWindup;
    h.doubleJumpRiseTimer = 0;
    h.jumpHoldTimer = 0;
    h.glidePrimed = false;
  }
  primeGlide(h) {
    h.glidePrimed = true;
  }
  updateGlide(h, dt, { holdingJump = false, onWall = h.onWall } = {}) {
    if (!holdingJump)
      h.glidePrimed = false;
    const opened = !!h.glidePrimed && holdingJump && h.vy > 0 && !h.onGround && onWall === 0;
    const wasGliding = h.gliding;
    h.gliding = opened;
    h.gravityScale = opened ? this.glideGravityScale : Math.min(1, h.gravityScale + this.glideRestore * dt);
    return { gliding: opened, opened: opened && !wasGliding, gravityScale: h.gravityScale };
  }
  updateDoubleJump(h, dt) {
    if (h.doubleJumpWindupTimer > 0) {
      h.doubleJumpWindupTimer = Math.max(0, h.doubleJumpWindupTimer - dt);
      if (h.doubleJumpWindupTimer === 0)
        h.doubleJumpRiseTimer = this.doubleJumpRise;
    }
    if (h.doubleJumpRiseTimer > 0) {
      h.vy = -this.doubleJumpSpeed;
      h.doubleJumpRiseTimer = Math.max(0, h.doubleJumpRiseTimer - dt);
    }
  }
  updateJumpCut(h, dt, { holdingJump = false } = {}) {
    if (h.jumpingFromInput && h.vy < 0) {
      h.jumpHoldTimer += dt;
      if (!holdingJump && h.jumpHoldTimer >= h.jumpMinHoldTime) {
        h.vy *= 0.5;
        h.jumpingFromInput = false;
        h.jumpRiseTimer = 0;
      } else if (h.jumpRiseTimer > 0 && (holdingJump || h.jumpHoldTimer < h.jumpMinHoldTime)) {
        h.vy = -h.jumpVelocity;
        h.jumpRiseTimer = Math.max(0, h.jumpRiseTimer - dt);
      }
    }
    if (h.vy >= 0)
      h.jumpingFromInput = false;
  }
  startShuttlecock(h, speed, sound = null) {
    h.shuttlecock = { speed, sound };
    return h.shuttlecock;
  }
  endShuttlecock(h, carry = true) {
    const c = h.shuttlecock;
    if (!c)
      return null;
    h.shuttlecock = null;
    if (c.sound)
      c.sound.pause();
    if (carry && !h.onGround) {
      h.extraAirVx = c.speed;
      h.extraAirDecay = this.shuttlecockDecay;
    }
    return c;
  }
  updateShuttlecock(h, { attackAnimTimer = h.attackAnimTimer, dashHeld = false } = {}) {
    const c = h.shuttlecock;
    if (!c)
      return { active: false, ended: false, airSprint: false, speed: 0 };
    if (attackAnimTimer > 0 || h.vy >= 0 && !h.jumpingFromInput && !h.onGround) {
      const speed = c.speed;
      this.endShuttlecock(h, true);
      return { active: false, ended: true, airSprint: attackAnimTimer <= 0 && dashHeld, speed };
    }
    h.vx = c.speed;
    return { active: true, ended: false, airSprint: false, speed: c.speed };
  }
  shuttlecockLanded(h, dashHeld = false) {
    this.endShuttlecock(h, false);
    return !!dashHeld;
  }
}
// packages/fsm-2d/platformer/projectile-registry-2d.js
class ProjectileRegistry2D extends Array {
  constructor() {
    super();
    this.kinds = new Map;
    this.fallback = null;
  }
  register(type, handler) {
    this.kinds.set(type, handler || {});
    return this;
  }
  setFallback(fn) {
    this.fallback = fn;
    return this;
  }
  spawn(type, opts = {}) {
    const p = { type, ...opts };
    this.push(p);
    return p;
  }
  update(dt, ctx = {}) {
    for (let i = this.length - 1;i >= 0; i--) {
      const p = this[i];
      const handler = this.kinds.get(p.type);
      const done = (handler?.update ?? this.fallback)?.(p, dt, ctx);
      if (done || p.dead)
        this.splice(i, 1);
    }
    return this.length;
  }
  draw(ctx, fallback = null) {
    for (let i = 0;i < this.length; i++) {
      const p = this[i];
      const handler = this.kinds.get(p.type);
      const painter = handler?.draw ?? fallback;
      painter?.(p, ctx);
    }
  }
}
// packages/fsm-2d/platformer/sprite-fx-2d.js
function pointInPolygon2D(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1;i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = yi > py !== yj > py && px < (xj - xi) * (py - yi) / (yj - yi + 0.000000000001) + xi;
    if (intersect)
      inside = !inside;
  }
  return inside;
}
function distPointToSegSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0.000000000001 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy);
}
function polygonHitsCircle2D(poly, cx, cy, r) {
  if (!poly?.length)
    return false;
  if (pointInPolygon2D(cx, cy, poly))
    return true;
  const r2 = r * r;
  for (let i = 0, j = poly.length - 1;i < poly.length; j = i++) {
    if (distPointToSegSq(cx, cy, poly[j][0], poly[j][1], poly[i][0], poly[i][1]) <= r2) {
      return true;
    }
  }
  return false;
}
function polygonHitsRect2D(poly, rect) {
  if (!poly?.length)
    return false;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0;i < poly.length; i++) {
    const [x, y] = poly[i];
    if (x < minX)
      minX = x;
    if (x > maxX)
      maxX = x;
    if (y < minY)
      minY = y;
    if (y > maxY)
      maxY = y;
  }
  if (maxX < rect.left || minX > rect.right || maxY < rect.top || minY > rect.bottom)
    return false;
  for (let i = 0;i < poly.length; i++) {
    const [x, y] = poly[i];
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)
      return true;
  }
  const corners = [
    [rect.left, rect.top],
    [rect.right, rect.top],
    [rect.right, rect.bottom],
    [rect.left, rect.bottom]
  ];
  for (const [cx, cy] of corners) {
    if (pointInPolygon2D(cx, cy, poly))
      return true;
  }
  const rcx = (rect.left + rect.right) * 0.5;
  const rcy = (rect.top + rect.bottom) * 0.5;
  const rad = Math.min(rect.right - rect.left, rect.bottom - rect.top) * 0.5;
  return polygonHitsCircle2D(poly, rcx, rcy, rad);
}

class SpriteAnim2D {
  constructor(clips = {}) {
    this.clips = { ...clips };
    this.clipName = null;
    this.time = 0;
    this.frameIndex = 0;
    this.loopStart = 0;
    this.fixedFrame = null;
    this.finished = false;
    this.onComplete = null;
    this.flipX = false;
    this.flipY = false;
  }
  addClips(map) {
    Object.assign(this.clips, map);
    return this;
  }
  play(name, { restart = false, flipX = this.flipX, flipY = this.flipY, loopStart = null } = {}) {
    if (this.clipName !== name || restart) {
      this.clipName = name;
      this.time = 0;
      this.frameIndex = 0;
      this.fixedFrame = null;
      this.finished = false;
      const clip = this.clips[name];
      this.loopStart = Math.max(0, loopStart ?? clip?.loopStart ?? 0);
    } else if (loopStart != null) {
      this.loopStart = Math.max(0, loopStart);
    }
    this.flipX = flipX;
    this.flipY = flipY;
    return this;
  }
  setFrame(index) {
    const clip = this.clips[this.clipName];
    if (!clip?.frames?.length)
      return this.currentFrame;
    this.fixedFrame = Math.max(0, Math.min(clip.frames.length - 1, index | 0));
    this.frameIndex = this.fixedFrame;
    return this.currentFrame;
  }
  releaseFrame() {
    this.fixedFrame = null;
  }
  update(dt, onEvent = null) {
    const clip = this.clips[this.clipName];
    if (!clip || !clip.frames?.length)
      return this.currentFrame;
    const count = clip.frames.length;
    if (this.fixedFrame != null) {
      this.frameIndex = Math.min(this.fixedFrame, count - 1);
      return this.currentFrame;
    }
    if (this.finished)
      return this.currentFrame;
    const fps = clip.fps || 12;
    const prevIdx = this.frameIndex;
    this.time += dt;
    const raw = Math.floor(this.time * fps);
    if (clip.loop !== false) {
      const start = Math.min(this.loopStart ?? clip.loopStart ?? 0, count - 1);
      this.frameIndex = raw < count ? Math.max(0, raw) : start + (raw - start) % Math.max(1, count - start);
    } else if (raw >= count - 1) {
      this.frameIndex = count - 1;
      this.finished = true;
      this.onComplete?.(this.clipName, this.frameIndex);
    } else {
      this.frameIndex = Math.max(0, raw);
    }
    if (onEvent && clip.events && this.frameIndex !== prevIdx && clip.events[this.frameIndex]) {
      onEvent(clip.events[this.frameIndex], this.frameIndex, this.clipName);
    }
    return this.currentFrame;
  }
  get currentFrame() {
    const clip = this.clips[this.clipName];
    if (!clip?.frames?.length)
      return null;
    return clip.frames[Math.min(this.frameIndex, clip.frames.length - 1)];
  }
}

class SpriteVfxPool2D {
  constructor() {
    this.active = [];
  }
  spawn({ frames, x, y, fps = 18, scale = 1, rotation = 0, flipX = false, flipY = false, alpha = 1, fadeOut = true, layer = "front" }) {
    if (!frames?.length)
      return null;
    const fx = { frames, x, y, fps, scale, rotation, flipX, flipY, alpha, fadeOut, layer, time: 0, frameIndex: 0, alive: true };
    this.active.push(fx);
    return fx;
  }
  update(dt) {
    for (let i = this.active.length - 1;i >= 0; i--) {
      const fx = this.active[i];
      fx.time += dt;
      const idx = Math.floor(fx.time * fx.fps);
      if (idx >= fx.frames.length) {
        fx.alive = false;
        this.active.splice(i, 1);
      } else {
        fx.frameIndex = idx;
      }
    }
  }
  clear() {
    this.active.length = 0;
  }
}

class Camera2DFx {
  constructor({ x = 0, y = 0, smoothTime = 0.14, lookAheadX = 72, shakeDecay = 3.2, maxShakePx = 18 } = {}) {
    this.x = x;
    this.y = y;
    this._vx = 0;
    this._vy = 0;
    this.smoothTime = smoothTime;
    this.lookAheadX = lookAheadX;
    this.shakeDecay = shakeDecay;
    this.maxShakePx = maxShakePx;
    this.trauma = 0;
    this.shakeDirX = 0;
    this.shakeDirY = 0;
    this.shakeOffsetX = 0;
    this.shakeOffsetY = 0;
    this.hitstopTimer = 0;
    this._phase = 0;
  }
  addShake(amount = 0.45, dirX = 0, dirY = 0) {
    this.trauma = Math.min(1, this.trauma + amount);
    if (dirX !== 0 || dirY !== 0) {
      const len = Math.hypot(dirX, dirY) || 1;
      this.shakeDirX = dirX / len;
      this.shakeDirY = dirY / len;
    } else {
      this.shakeDirX = 0;
      this.shakeDirY = 0;
    }
  }
  addHitstop(seconds) {
    this.hitstopTimer = Math.max(this.hitstopTimer, seconds);
  }
  update(dt, { targetX = this.x, targetY = this.y, facing = 1, lockAreas = null } = {}) {
    this._phase += dt * 48;
    let frozen = false;
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - dt);
      frozen = true;
    }
    let desiredX = targetX + facing * this.lookAheadX;
    let desiredY = targetY;
    if (lockAreas?.length) {
      const area = pickCameraLockArea(lockAreas, targetX, targetY);
      if (area) {
        if (area.minX != null)
          desiredX = Math.max(area.minX, desiredX);
        if (area.maxX != null)
          desiredX = Math.min(area.maxX, desiredX);
        if (area.minY != null)
          desiredY = Math.max(area.minY, desiredY);
        if (area.maxY != null)
          desiredY = Math.min(area.maxY, desiredY);
      }
    }
    const sx = smoothDamp(this.x, desiredX, this._vx, this.smoothTime, Infinity, dt);
    const sy = smoothDamp(this.y, desiredY, this._vy, this.smoothTime, Infinity, dt);
    this.x = sx.value;
    this._vx = sx.velocity;
    this.y = sy.value;
    this._vy = sy.velocity;
    if (this.trauma > 0) {
      const mag = this.trauma * this.trauma * this.maxShakePx;
      const n1 = Math.sin(this._phase * 1.7 + 0.3);
      const n2 = Math.cos(this._phase * 2.3 + 1.1);
      if (this.shakeDirX !== 0 || this.shakeDirY !== 0) {
        this.shakeOffsetX = (this.shakeDirX * 0.7 + n1 * 0.3) * mag;
        this.shakeOffsetY = (this.shakeDirY * 0.7 + n2 * 0.3) * mag;
      } else {
        this.shakeOffsetX = n1 * mag;
        this.shakeOffsetY = n2 * mag;
      }
      this.trauma = Math.max(0, this.trauma - this.shakeDecay * dt);
    } else {
      this.shakeOffsetX = 0;
      this.shakeOffsetY = 0;
    }
    return {
      frozen,
      x: this.x,
      y: this.y,
      renderX: this.x + this.shakeOffsetX,
      renderY: this.y + this.shakeOffsetY
    };
  }
  parallaxOffset(factor = 0.5) {
    return {
      x: -(this.x + this.shakeOffsetX) * factor,
      y: -(this.y + this.shakeOffsetY) * factor
    };
  }
}
// packages/fsm-2d/grid/lane-grid-2d.js
class LaneGrid2D {
  constructor({
    rows = 5,
    cols = 9,
    originX = 120,
    originY = 96,
    cellW = 84,
    cellH = 98,
    minPlaceCol = 0,
    maxPlaceCol = cols - 1
  } = {}) {
    this.rows = rows;
    this.cols = cols;
    this.originX = originX;
    this.originY = originY;
    this.cellW = cellW;
    this.cellH = cellH;
    this.minPlaceCol = minPlaceCol;
    this.maxPlaceCol = maxPlaceCol;
  }
  get width() {
    return this.cols * this.cellW;
  }
  get height() {
    return this.rows * this.cellH;
  }
  inBounds(row, col) {
    return row >= 0 && row < this.rows && col >= 0 && col < this.cols;
  }
  canPlaceAt(row, col) {
    return this.inBounds(row, col) && col >= this.minPlaceCol && col <= this.maxPlaceCol;
  }
  cellAt(x, y) {
    const col = Math.floor((x - this.originX) / this.cellW);
    const row = Math.floor((y - this.originY) / this.cellH);
    if (!this.inBounds(row, col))
      return null;
    return { row, col };
  }
  cellCenter(row, col) {
    return {
      x: this.originX + (col + 0.5) * this.cellW,
      y: this.originY + (row + 0.5) * this.cellH
    };
  }
  laneFeetY(row, feetRatio = 0.86) {
    return this.originY + (row + feetRatio) * this.cellH;
  }
  entitiesInRow(entities, row, minX = -Infinity, maxX = Infinity, predicate = null) {
    const out = [];
    for (let i = 0;i < entities.length; i++) {
      const e = entities[i];
      if (!e || e.dead || e.row !== row)
        continue;
      if (e.x < minX || e.x > maxX)
        continue;
      if (predicate && !predicate(e))
        continue;
      out.push(e);
    }
    return out;
  }
  nearestAhead(entities, row, x, { dir = 1, maxRange = Infinity, predicate = null } = {}) {
    let best = null;
    let bestDist = maxRange;
    for (let i = 0;i < entities.length; i++) {
      const e = entities[i];
      if (!e || e.dead || e.row !== row)
        continue;
      if (predicate && !predicate(e))
        continue;
      const d = (e.x - x) * dir;
      if (d >= 0 && d < bestDist) {
        bestDist = d;
        best = e;
      }
    }
    return best;
  }
  entitiesInRadius(entities, x, y, r, { row = null, maxRowDelta = Infinity, predicate = null } = {}) {
    const r2 = r * r;
    const out = [];
    for (let i = 0;i < entities.length; i++) {
      const e = entities[i];
      if (!e || e.dead)
        continue;
      if (row != null && Math.abs((e.row ?? 0) - row) > maxRowDelta)
        continue;
      const dx = e.x - x;
      const dy = (e.y ?? this.laneFeetY(e.row ?? 0)) - y;
      if (dx * dx + dy * dy <= r2 && (!predicate || predicate(e)))
        out.push(e);
    }
    return out;
  }
  sortByLaneDepth(entities) {
    return entities.slice().sort((a, b) => {
      const dr = (a.row ?? 0) - (b.row ?? 0);
      if (dr !== 0)
        return dr;
      const dy = (a.y ?? 0) - (b.y ?? 0);
      if (Math.abs(dy) > 0.5)
        return dy;
      return (a.zBias ?? 0) - (b.zBias ?? 0);
    });
  }
}
// packages/fsm-2d/grid/card-deck-2d.js
class CardDeckBar {
  constructor({ cards = [], currency = 150, events = null } = {}) {
    this.currency = currency;
    this.events = events;
    this.selectedIndex = -1;
    this.cards = cards.map((c, idx) => ({
      id: c.id,
      label: c.label ?? c.id,
      cost: c.cost ?? 0,
      cooldown: c.cooldown ?? 0,
      remaining: c.initialCooldown ?? 0,
      hotkey: c.hotkey ?? String(idx + 1),
      meta: c.meta ?? null
    }));
  }
  addCurrency(amount) {
    this.currency = Math.max(0, this.currency + amount);
    this.events?.emit("deck:currency", { currency: this.currency, delta: amount });
    return this.currency;
  }
  get selectedCard() {
    return this.selectedIndex >= 0 ? this.cards[this.selectedIndex] || null : null;
  }
  canPlay(index) {
    const c = this.cards[index];
    if (!c)
      return { ok: false, reason: "invalid" };
    if (c.remaining > 0)
      return { ok: false, reason: "cooldown", remaining: c.remaining };
    if (this.currency < c.cost)
      return { ok: false, reason: "currency", need: c.cost, have: this.currency };
    return { ok: true, card: c };
  }
  select(index) {
    if (index < 0 || index >= this.cards.length) {
      this.selectedIndex = -1;
      return null;
    }
    const check = this.canPlay(index);
    if (!check.ok)
      return null;
    this.selectedIndex = this.selectedIndex === index ? -1 : index;
    this.events?.emit("deck:select", { index: this.selectedIndex, card: this.selectedCard });
    return this.selectedCard;
  }
  tryPlay(index = this.selectedIndex) {
    const check = this.canPlay(index);
    if (!check.ok)
      return check;
    const c = check.card;
    this.currency -= c.cost;
    c.remaining = c.cooldown;
    this.selectedIndex = -1;
    this.events?.emit("deck:play", { index, card: c, currency: this.currency });
    return { ok: true, card: c, currency: this.currency };
  }
  tick(dt) {
    if (!(dt > 0))
      return;
    for (const c of this.cards) {
      if (c.remaining > 0)
        c.remaining = Math.max(0, c.remaining - dt);
    }
  }
}

class CollectiblePool2D {
  constructor({ bankX = 60, bankY = 44, gravity = 520, collectSpeed = 12, onCollect = null } = {}) {
    this.bankX = bankX;
    this.bankY = bankY;
    this.gravity = gravity;
    this.collectSpeed = collectSpeed;
    this.onCollect = onCollect;
    this.items = [];
    this._nextId = 1;
  }
  spawn({ x, y, vx = 0, vy = -180, floorY = y + 36, value = 25, radius = 26, lifetime = 10, kind = "sun", autoCollectDelay = Infinity }) {
    const item = {
      id: this._nextId++,
      kind,
      x,
      y,
      vx,
      vy,
      floorY,
      value,
      radius,
      age: 0,
      lifetime,
      autoCollectDelay,
      landed: false,
      collecting: false,
      collected: false
    };
    this.items.push(item);
    return item;
  }
  burst({ x, y, count = 4, value = 25, floorY = y + 32, kind = "sun" }) {
    const spawned = [];
    for (let i = 0;i < count; i++) {
      const spread = count > 1 ? (i / (count - 1) - 0.5) * 160 : 0;
      spawned.push(this.spawn({
        x,
        y,
        vx: spread,
        vy: -190 - i % 2 * 45,
        floorY: floorY + i % 2 * 10,
        value,
        kind
      }));
    }
    return spawned;
  }
  collect(item) {
    if (!item || item.collecting || item.collected)
      return false;
    item.collecting = true;
    return true;
  }
  clickAt(mx, my, pad = 6) {
    for (let i = this.items.length - 1;i >= 0; i--) {
      const it = this.items[i];
      if (it.collecting)
        continue;
      const r = it.radius + pad;
      const dx = mx - it.x;
      const dy = my - it.y;
      if (dx * dx + dy * dy <= r * r) {
        this.collect(it);
        return it;
      }
    }
    return null;
  }
  update(dt) {
    if (!(dt > 0))
      return;
    for (let i = this.items.length - 1;i >= 0; i--) {
      const it = this.items[i];
      it.age += dt;
      if (it.collecting) {
        const k = Math.min(1, dt * this.collectSpeed);
        it.x += (this.bankX - it.x) * k;
        it.y += (this.bankY - it.y) * k;
        if (Math.hypot(this.bankX - it.x, this.bankY - it.y) < 10) {
          it.collected = true;
          this.items.splice(i, 1);
          this.onCollect?.(it);
        }
        continue;
      }
      if (!it.landed) {
        it.vy += this.gravity * dt;
        it.x += it.vx * dt;
        it.y += it.vy * dt;
        if (it.y >= it.floorY) {
          it.y = it.floorY;
          it.vx *= 0.35;
          if (Math.abs(it.vy) > 65) {
            it.vy = -it.vy * 0.28;
          } else {
            it.vy = 0;
            it.vx = 0;
            it.landed = true;
          }
        }
      }
      if (it.age >= it.autoCollectDelay) {
        this.collect(it);
      } else if (it.age >= it.lifetime) {
        this.items.splice(i, 1);
      }
    }
  }
  clear() {
    this.items.length = 0;
  }
}
// packages/fsm-2d/grid/lane-combat-2d.js
function applyLayeredDamage(entity, amount, { bypassArmor2 = false, chillDuration = 0, explosive = false } = {}) {
  let rem = Math.max(0, amount);
  let armor2Damage = 0;
  let armor1Damage = 0;
  let bodyDamage = 0;
  let armor2Broken = false;
  let armor1Broken = false;
  if (chillDuration > 0 && !bypassArmor2 && (entity.armor2 ?? 0) > 0) {} else if (chillDuration > 0) {
    entity.chillTimer = Math.max(entity.chillTimer ?? 0, chillDuration);
  }
  if (rem > 0 && !bypassArmor2 && (entity.armor2 ?? 0) > 0) {
    const take = Math.min(entity.armor2, rem);
    entity.armor2 -= take;
    armor2Damage = take;
    rem -= take;
    if (entity.armor2 <= 0) {
      entity.armor2 = 0;
      armor2Broken = true;
    }
  }
  if (rem > 0 && (entity.armor1 ?? 0) > 0) {
    const take = Math.min(entity.armor1, rem);
    entity.armor1 -= take;
    armor1Damage = take;
    rem -= take;
    if (entity.armor1 <= 0) {
      entity.armor1 = 0;
      armor1Broken = true;
    }
  }
  if (rem > 0 && (entity.hp ?? 0) > 0) {
    const take = Math.min(entity.hp, rem);
    entity.hp -= take;
    bodyDamage = take;
    rem -= take;
  }
  const killed = (entity.hp ?? 0) <= 0;
  if (killed)
    entity.dead = true;
  const calcStage = (cur, max) => {
    if (!max || max <= 0 || cur <= 0)
      return 3;
    const ratio = cur / max;
    return ratio > 0.66 ? 0 : ratio > 0.33 ? 1 : 2;
  };
  return {
    armor2Damage,
    armor1Damage,
    bodyDamage,
    totalDamage: armor2Damage + armor1Damage + bodyDamage,
    armor2Broken,
    armor1Broken,
    armor1Stage: calcStage(entity.armor1 ?? 0, entity.maxArmor1 ?? 0),
    armor2Stage: calcStage(entity.armor2 ?? 0, entity.maxArmor2 ?? 0),
    explosive,
    killed
  };
}

class Projectile2DSystem {
  constructor() {
    this.items = [];
    this._nextId = 1;
  }
  spawn({
    kind = "straight",
    row = 0,
    x = 0,
    y = 0,
    vx = 360,
    vy = 0,
    targetX = null,
    targetY = null,
    flightTime = 0.65,
    arcHeight = 95,
    damage = 20,
    radius = 16,
    splashRadius = 0,
    bypassArmor2 = false,
    chillDuration = 0,
    maxX = 1200,
    minX = -100,
    data = null
  }) {
    const p = {
      id: this._nextId++,
      kind,
      row,
      x,
      y,
      startX: x,
      startY: y,
      vx,
      vy,
      targetX: targetX ?? x + vx * flightTime,
      targetY: targetY ?? y,
      flightTime: Math.max(0.05, flightTime),
      arcHeight,
      elapsed: 0,
      damage,
      radius,
      splashRadius,
      bypassArmor2: bypassArmor2 || kind === "pierce" || kind === "lob",
      chillDuration,
      minX,
      maxX,
      hitIds: new Set,
      data,
      alive: true
    };
    this.items.push(p);
    return p;
  }
  update(dt, targets = [], onHit = null) {
    if (!(dt > 0))
      return;
    for (let i = this.items.length - 1;i >= 0; i--) {
      const p = this.items[i];
      p.elapsed += dt;
      if (p.kind === "lob") {
        const t = Math.min(1, p.elapsed / p.flightTime);
        p.x = p.startX + (p.targetX - p.startX) * t;
        p.y = p.startY + (p.targetY - p.startY) * t - 4 * p.arcHeight * t * (1 - t);
        if (t >= 1) {
          this._resolveImpact(p, targets, onHit);
          p.alive = false;
          this.items.splice(i, 1);
        }
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.x < p.minX || p.x > p.maxX) {
        p.alive = false;
        this.items.splice(i, 1);
        continue;
      }
      for (let j = 0;j < targets.length; j++) {
        const tgt = targets[j];
        if (!tgt || tgt.dead || tgt.row !== p.row)
          continue;
        if (p.hitIds.has(tgt.id ?? tgt))
          continue;
        const hitR = p.radius + (tgt.hitRadius ?? 22);
        if (Math.abs(tgt.x - p.x) <= hitR) {
          p.hitIds.add(tgt.id ?? tgt);
          const res = applyLayeredDamage(tgt, p.damage, {
            bypassArmor2: p.bypassArmor2,
            chillDuration: p.chillDuration
          });
          onHit?.(p, tgt, res);
          if (p.kind !== "pierce") {
            if (p.splashRadius > 0)
              this._applySplash(p, targets, tgt, onHit);
            p.alive = false;
            this.items.splice(i, 1);
            break;
          }
        }
      }
    }
  }
  _resolveImpact(p, targets, onHit) {
    const hitRange = Math.max(p.radius, p.splashRadius || 28);
    for (let j = 0;j < targets.length; j++) {
      const tgt = targets[j];
      if (!tgt || tgt.dead || tgt.row !== p.row)
        continue;
      if (Math.abs(tgt.x - p.x) <= hitRange + (tgt.hitRadius ?? 20)) {
        const res = applyLayeredDamage(tgt, p.damage, {
          bypassArmor2: p.bypassArmor2,
          chillDuration: p.chillDuration
        });
        onHit?.(p, tgt, res);
        if (!(p.splashRadius > 0))
          break;
      }
    }
  }
  _applySplash(p, targets, primary, onHit) {
    for (let j = 0;j < targets.length; j++) {
      const tgt = targets[j];
      if (!tgt || tgt.dead || tgt === primary)
        continue;
      if (Math.abs((tgt.row ?? 0) - p.row) > 1)
        continue;
      if (Math.abs(tgt.x - p.x) <= p.splashRadius) {
        const res = applyLayeredDamage(tgt, Math.round(p.damage * 0.5), {
          bypassArmor2: true,
          chillDuration: p.chillDuration
        });
        onHit?.(p, tgt, res);
      }
    }
  }
  clear() {
    this.items.length = 0;
  }
}

class FloatingFeedback2D {
  constructor() {
    this.pops = [];
    this.banners = [];
  }
  spawnPop({ text, x, y, color = "#ffd447", vy = -38, duration = 0.9 }) {
    const rec = { text, x, y, color, vy, age: 0, duration };
    this.pops.push(rec);
    return rec;
  }
  pushBanner({ title, subtitle = "", duration = 2.2 }) {
    const rec = { title, subtitle, age: 0, duration };
    this.banners.push(rec);
    return rec;
  }
  get activeBanner() {
    return this.banners[0] || null;
  }
  update(dt) {
    if (!(dt > 0))
      return;
    for (let i = this.pops.length - 1;i >= 0; i--) {
      const p = this.pops[i];
      p.age += dt;
      p.y += p.vy * dt;
      if (p.age >= p.duration)
        this.pops.splice(i, 1);
    }
    if (this.banners.length) {
      const b = this.banners[0];
      b.age += dt;
      if (b.age >= b.duration)
        this.banners.shift();
    }
  }
  clear() {
    this.pops.length = 0;
    this.banners.length = 0;
  }
}
// packages/fsm-2d/platformer/vector-projectile-2d.js
var TAU = Math.PI * 2;
function wrapAngle(a) {
  a %= TAU;
  if (a > Math.PI)
    a -= TAU;
  else if (a < -Math.PI)
    a += TAU;
  return a;
}

class VectorProjectile2DSystem {
  constructor({ limit = 1024 } = {}) {
    this.items = [];
    this.limit = Math.max(1, limit | 0);
    this._nextId = 1;
  }
  spawn({
    x = 0,
    y = 0,
    vx = 0,
    vy = 0,
    radius = 8,
    life = 2,
    gravity = 0,
    drag = 0,
    angle = null,
    spin = 0,
    faceVelocity = true,
    pierce = false,
    maxHits = pierce ? Infinity : 1,
    hitCooldown = 0,
    homing = 0,
    target = null,
    bounce = 0,
    bounds = null,
    data = null
  } = {}) {
    const p = {
      id: this._nextId++,
      x,
      y,
      vx,
      vy,
      radius,
      life,
      maxLife: life,
      age: 0,
      gravity,
      drag,
      angle: angle ?? Math.atan2(vy, vx),
      spin,
      faceVelocity,
      pierce,
      maxHits,
      hitCooldown,
      homing,
      target,
      bounce,
      bounds,
      data,
      hits: 0,
      alive: true,
      _hitAt: new Map
    };
    this.items.push(p);
    if (this.items.length > this.limit)
      this.items.shift();
    return p;
  }
  update(dt, targets = [], onHit = null) {
    if (!(dt > 0))
      return this.items.length;
    for (let i = this.items.length - 1;i >= 0; i--) {
      const p = this.items[i];
      p.age += dt;
      p.life -= dt;
      if (p.life <= 0 || !p.alive) {
        p.alive = false;
        this.items.splice(i, 1);
        continue;
      }
      if (p.homing > 0 && p.target) {
        const tx = p.target.x, ty = p.target.y;
        if (Number.isFinite(tx) && Number.isFinite(ty)) {
          const speed = Math.hypot(p.vx, p.vy);
          if (speed > 0.000001) {
            const current = Math.atan2(p.vy, p.vx);
            const desired = Math.atan2(ty - p.y, tx - p.x);
            const diff = wrapAngle(desired - current);
            const turn = Math.max(-p.homing * dt, Math.min(p.homing * dt, diff));
            const next = current + turn;
            p.vx = Math.cos(next) * speed;
            p.vy = Math.sin(next) * speed;
          }
        }
      }
      p.vy += p.gravity * dt;
      if (p.drag > 0) {
        const k = Math.max(0, 1 - p.drag * dt);
        p.vx *= k;
        p.vy *= k;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.spin !== 0)
        p.angle += p.spin * dt;
      else if (p.faceVelocity)
        p.angle = Math.atan2(p.vy, p.vx);
      if (p.bounds && p.bounce > 0) {
        const b = p.bounds;
        if (b.left != null && p.x - p.radius < b.left) {
          p.x = b.left + p.radius;
          p.vx = Math.abs(p.vx);
          p.bounce--;
        } else if (b.right != null && p.x + p.radius > b.right) {
          p.x = b.right - p.radius;
          p.vx = -Math.abs(p.vx);
          p.bounce--;
        }
        if (b.top != null && p.y - p.radius < b.top) {
          p.y = b.top + p.radius;
          p.vy = Math.abs(p.vy);
          p.bounce--;
        } else if (b.bottom != null && p.y + p.radius > b.bottom) {
          p.y = b.bottom - p.radius;
          p.vy = -Math.abs(p.vy);
          p.bounce--;
        }
      }
      if (targets?.length) {
        let consumed = false;
        for (let j = 0;j < targets.length; j++) {
          const t = targets[j];
          if (!t || t.dead)
            continue;
          const id = t.id ?? t;
          const last = p._hitAt.get(id);
          if (last != null && (!p.hitCooldown || p.age - last < p.hitCooldown))
            continue;
          const rr = p.radius + (t.radius ?? t.hitRadius ?? 0);
          const dx = p.x - t.x, dy = p.y - t.y;
          if (dx * dx + dy * dy > rr * rr)
            continue;
          p.hits++;
          p._hitAt.set(id, p.age);
          onHit?.(p, t);
          if (!p.alive) {
            consumed = true;
            break;
          }
          if (!p.pierce || p.hits >= p.maxHits) {
            p.alive = false;
            consumed = true;
            break;
          }
        }
        if (consumed) {
          this.items.splice(i, 1);
          continue;
        }
      }
    }
    return this.items.length;
  }
  clear() {
    this.items.length = 0;
  }
  get count() {
    return this.items.length;
  }
}
// packages/fsm-2d/platformer/sakuga-fx-2d.js
var TAU2 = Math.PI * 2;
var clamp01 = (v) => v < 0 ? 0 : v > 1 ? 1 : v;
var easeOut = (t) => 1 - (1 - t) ** 3;
var easeIn = (t) => t * t * t;
var easeBack = (t) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2;
function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = s + 1831565813 >>> 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
var PERM = new Uint8Array(512);
{
  const r = mulberry32(1337);
  for (let i = 0;i < 256; i++)
    PERM[i] = i;
  for (let i = 255;i > 0; i--) {
    const j = r() * (i + 1) | 0;
    const tmp = PERM[i];
    PERM[i] = PERM[j];
    PERM[j] = tmp;
  }
  for (let i = 256;i < 512; i++)
    PERM[i] = PERM[i - 256];
}
var fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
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
var DEFAULT_PALETTE = {
  fill: "#ffffff",
  shade: "#b8b3ff",
  line: "#5a4fd8",
  accent: "#ff5fa8",
  ink: "#1d1a4a",
  flameCore: "#fffae6",
  flameMid: "#ffaa3c",
  flameOuter: "#ff4614"
};
var LIMB_INK = "#251d16";
function springStep(s, dt, k = 300, d = 20, maxStep = 0.008) {
  if (!(dt > 0))
    return s.x;
  const n = Math.ceil(dt / maxStep);
  const h = dt / n;
  const to = s.to;
  let x = s.x;
  let v = s.v;
  for (let i = 0;i < n; i++) {
    v += (-k * (x - to) - d * v) * h;
    x += v * h;
  }
  s.x = x;
  s.v = v;
  return x;
}
function beat(t, bps = 2.1, phase = 0) {
  return Math.abs(Math.sin(Math.PI * (t * bps + phase)));
}
function ring(k, life = 14, w = 0.95, d = 3.4) {
  return k < 0 || k > life ? 0 : Math.exp(-k / d) * Math.cos(k * w);
}
function drawCelShape(ctx, shape, style, data, inner) {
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
  } else
    ctx.stroke(shape);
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
  } else
    ctx.fill(shape);
  ctx.restore();
  if (inner)
    inner(ctx, data);
  ctx.restore();
}
function drawNoodleLimb(ctx, x0, y0, x1, y1, sag = 0, width = 7, arriveAngle = undefined, color = LIMB_INK) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const l = Math.hypot(dx, dy) || 1;
  const cx = (x0 + x1) / 2 - dy / l * sag;
  const cy = (y0 + y1) / 2 + dx / l * sag;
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
function defaultCreateCanvas(w, h) {
  if (typeof OffscreenCanvas === "function")
    return new OffscreenCanvas(w, h);
  if (typeof document !== "undefined" && document.createElement) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }
  return null;
}
function traceBlob(ctx, fx) {
  const c = fx.circ;
  for (let i = 0;i < fx.n; i++) {
    const x = c[i * 3];
    const y = c[i * 3 + 1];
    const r = c[i * 3 + 2];
    if (r > 0.3) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU2);
    }
  }
}
function blobArcs(ctx, fx) {
  const c = fx.circ;
  ctx.strokeStyle = fx.pal.line;
  ctx.lineWidth = 1.5 * 0.75;
  ctx.beginPath();
  for (let i = 0;i < fx.n; i++) {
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
  for (let i = 0;i < n; i++) {
    const a = fx.rot + fx.sTurn + i / n * TAU2;
    const rr = R * (i & 1 ? j[i] * fx.sInner : j[i]);
    const px = fx.x + Math.cos(a) * rr;
    const py = fx.y + Math.sin(a) * rr;
    if (i)
      ctx.lineTo(px, py);
    else
      ctx.moveTo(px, py);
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
  const half = w / n * 0.62;
  ctx.moveTo(x - w * 0.62, y);
  for (let i = 0;i < n; i++) {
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
var CRESCENT_SEGMENTS = 26;
function traceCrescent(ctx, fx) {
  const N = CRESCENT_SEGMENTS;
  const { cx, cy, R, a0, sweep, head, tail, T } = fx;
  for (let i = 0;i <= N; i++) {
    const a = a0 + sweep * (tail + (head - tail) * (i / N));
    const px = cx + Math.cos(a) * R;
    const py = cy + Math.sin(a) * R;
    if (i)
      ctx.lineTo(px, py);
    else
      ctx.moveTo(px, py);
  }
  for (let i = N;i >= 0; i--) {
    const q = i / N;
    const a = a0 + sweep * (tail + (head - tail) * q);
    const rr = R - T * Math.sin(q * Math.PI) ** 0.7;
    ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
  }
  ctx.closePath();
}
var SMOKE = 0;
var IMPACT = 1;
var SPLASH = 2;
var SLASH = 3;
var ONOMATOPOEIA = 4;
var FLAME = 5;

class SakugaFx2D {
  constructor({ seed = 1, rng = null, palette = null, createCanvas = defaultCreateCanvas, grainSize = 128 } = {}) {
    this.seed = seed >>> 0;
    this._rng = rng || mulberry32(this.seed);
    this.palette = Object.assign({}, DEFAULT_PALETTE, palette || {});
    this._createCanvas = createCanvas;
    this.grainSize = grainSize;
    this.active = [];
    this.time = 0;
    this._timers = [];
    this._baked = new Map;
    this._grainTiles = undefined;
    this._grainCtx = null;
    this._grainPat = [null, null, null, null];
    this._style = { lineWidth: 1.5, line: "", shade: "", fill: "", offX: 0, offY: 0 };
  }
  get count() {
    return this.active.length;
  }
  _rr(a, b) {
    return a + this._rng() * (b - a);
  }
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
        for (let i = 1;i < m; i++) {
          const o = i * 5;
          lobes[o] = (i - 1) / n * TAU2 + this._rr(0, 0.6);
          lobes[o + 1] = this._rr(0.25, 0.9) * size * spread;
          lobes[o + 2] = this._rr(0.55, 1) * size;
          lobes[o + 3] = this._rr(0, TAU2);
          lobes[o + 4] = this._rr(0.6, 1.3);
        }
        Object.assign(fx, { code: SMOKE, life, vx, vy, size, n: m, lobes, circ: new Float64Array(m * 3) });
        break;
      }
      case "impact": {
        const { r = 44, spikes = 13, life = 0.34 } = opts;
        const j = new Float64Array(spikes * 2);
        for (let i = 0;i < j.length; i++)
          j[i] = i & 1 ? this._rr(0.34, 0.5) : this._rr(0.75, 1.15);
        const rot = this._rr(0, TAU2);
        const pins = new Float64Array(8 * 3);
        for (let i = 0;i < 8; i++) {
          pins[i * 3] = i / 8 * TAU2 + this._rr(0, 0.5);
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
        for (let i = 0;i < nt; i++) {
          const u = i / (nt - 1) - 0.5;
          tongues[i * 4] = u;
          tongues[i * 4 + 1] = h * this._rr(0.55, 1.1) * (1 - Math.abs(u) * 0.7);
          tongues[i * 4 + 2] = this._rr(-0.4, 0.4);
          tongues[i * 4 + 3] = this._rr(0, 0.14);
        }
        const dropData = new Float64Array(drops * 4);
        let total = life;
        for (let i = 0;i < drops; i++) {
          dropData[i * 4] = -Math.PI / 2 + this._rr(-1.1, 1.1);
          dropData[i * 4 + 1] = this._rr(100, 210);
          dropData[i * 4 + 2] = this._rr(2, 4);
          const dl = life * this._rr(0.8, 1.15);
          dropData[i * 4 + 3] = dl;
          if (dl > total)
            total = dl;
        }
        Object.assign(fx, {
          code: SPLASH,
          life: total,
          crownLife: life,
          w,
          nt,
          tongues,
          tips: new Float64Array(nt * 3),
          nd: drops,
          drops: dropData,
          gravity,
          dr: 0
        });
        break;
      }
      case "slash": {
        const { len = 110, angle = -0.5, life = 0.42, thick = 15, color = pal.accent, flipX = false } = opts;
        const R = len * 0.9;
        Object.assign(fx, {
          code: SLASH,
          life,
          color,
          flipX,
          R,
          T: thick,
          thick,
          cx: x - Math.cos(angle - Math.PI / 2) * R * 0.86,
          cy: y - Math.sin(angle - Math.PI / 2) * R * 0.86,
          a0: angle - Math.PI / 2 - 0.62,
          sweep: 1.24,
          head: 0,
          tail: 0
        });
        break;
      }
      case "onomatopoeia": {
        const {
          text = "DON",
          size = 48,
          rot = -0.14,
          life = 0.95,
          color = pal.ink,
          edge = pal.fill,
          dots = false,
          font = '"Arial Black", Impact, sans-serif'
        } = opts;
        const fontStr = `900 ${size}px ${font}`;
        const edgeW = size * 0.12;
        Object.assign(fx, {
          code: ONOMATOPOEIA,
          life,
          text,
          rot,
          color,
          edge,
          font: fontStr,
          edgeW,
          ph: this._rr(0, TAU2),
          spring: { x: 0.2, v: 0, to: 1 },
          canvas: this._bakeWord(text, fontStr, size, edgeW, color, edge, !!dots)
        });
        break;
      }
      case "flame": {
        const {
          dirX = 0,
          dirY = -1,
          len = 60,
          spread = 0.35,
          tongues = 7,
          embers = 18,
          power = 1,
          life = 1.5,
          fadeIn = 0.15,
          fadeOut = 0.35,
          emberSize = len * 0.035,
          core = pal.flameCore,
          mid = pal.flameMid,
          outer = pal.flameOuter
        } = opts;
        const emb = new Float64Array(embers * 2);
        for (let i = 0;i < emb.length; i++)
          emb[i] = this._rng();
        Object.assign(fx, {
          code: FLAME,
          life,
          dirX,
          dirY,
          len,
          spread,
          nTongues: tongues,
          nEmbers: embers,
          power,
          fadeIn,
          fadeOut,
          emberSize,
          core,
          mid,
          outer,
          emb,
          fseed: this._rr(0, 64)
        });
        break;
      }
      default:
        throw new Error(`SakugaFx2D.spawn: unknown kind '${kind}'`);
    }
    this.active.push(fx);
    return fx;
  }
  later(delay, fn) {
    const q = { at: this.time + delay, fn };
    const ts = this._timers;
    let i = ts.length;
    while (i > 0 && ts[i - 1].at > q.at)
      i--;
    ts.splice(i, 0, q);
  }
  advance(dt) {
    if (!(dt > 0))
      return;
    this.time += dt;
    const a = this.active;
    let w = 0;
    for (let i = 0;i < a.length; i++) {
      const fx = a[i];
      if (fx.dead)
        continue;
      fx.t += dt;
      if (fx.code === ONOMATOPOEIA)
        springStep(fx.spring, dt, 520, 17);
      if (fx.t >= fx.life) {
        fx.dead = true;
        continue;
      }
      a[w++] = fx;
    }
    a.length = w;
    const ts = this._timers;
    while (ts.length && ts[0].at <= this.time)
      ts.shift().fn();
  }
  remove(fx) {
    if (fx)
      fx.dead = true;
  }
  clear() {
    this.active.length = 0;
    this._timers.length = 0;
  }
  draw(ctx) {
    const a = this.active;
    if (!a.length)
      return;
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (let i = 0;i < a.length; i++) {
      const fx = a[i];
      if (fx.dead)
        continue;
      ctx.save();
      switch (fx.code) {
        case SMOKE:
          this._drawSmoke(ctx, fx);
          break;
        case IMPACT:
          this._drawImpact(ctx, fx);
          break;
        case SPLASH:
          this._drawSplash(ctx, fx);
          break;
        case SLASH:
          this._drawSlash(ctx, fx);
          break;
        case ONOMATOPOEIA:
          this._drawWord(ctx, fx);
          break;
        case FLAME:
          this._drawFlame(ctx, fx);
          break;
      }
      ctx.restore();
    }
    ctx.restore();
  }
  drawGrain(ctx, x, y, w, h, amount = 0.06) {
    const frame = Math.floor(this.time * 12) & 3;
    if (this._grainTiles === undefined)
      this._grainTiles = this._bakeGrain();
    const tiles = this._grainTiles;
    ctx.save();
    ctx.globalAlpha = amount;
    ctx.globalCompositeOperation = "overlay";
    if (tiles) {
      if (this._grainCtx !== ctx) {
        for (let k = 0;k < 4; k++)
          this._grainPat[k] = ctx.createPattern(tiles[k], "repeat");
        this._grainCtx = ctx;
      }
      ctx.fillStyle = this._grainPat[frame];
      ctx.fillRect(x, y, w, h);
    } else {
      const count = Math.min(4096, Math.ceil(w * h / 256));
      let s = Math.imul(this.seed ^ 1540483477, 668265261) + frame * 2654435761 >>> 0;
      for (let i = 0;i < count; i++) {
        s = s + 1831565813 >>> 0;
        let t = Math.imul(s ^ s >>> 15, 1 | s);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        t = (t ^ t >>> 14) >>> 0;
        ctx.fillStyle = t & 1 ? "#ffffff" : "#000000";
        ctx.fillRect(x + (t >>> 1 & 65535) / 65536 * w, y + (t >>> 17) / 32768 * h, 1.5, 1.5);
      }
    }
    ctx.restore();
  }
  _bakeGrain() {
    const make = this._createCanvas;
    if (!make)
      return null;
    const size = this.grainSize;
    const tiles = [];
    for (let k = 0;k < 4; k++) {
      const c = make(size, size);
      const g = c?.getContext?.("2d");
      if (!g?.createImageData || !g.putImageData)
        return null;
      const d = g.createImageData(size, size);
      const r = mulberry32(Math.imul(this.seed, 4) + 99 + k >>> 0);
      const px = d.data;
      for (let i = 0;i < px.length; i += 4) {
        const v = r() * 255 | 0;
        px[i] = px[i + 1] = px[i + 2] = v;
        px[i + 3] = 255;
      }
      g.putImageData(d, 0, 0);
      tiles.push(c);
    }
    return tiles;
  }
  _bakeWord(text, font, size, edgeW, color, edge, dots) {
    const key = `${text}\x00${font}\x00${color}\x00${edge}\x00${dots ? 1 : 0}`;
    if (this._baked.has(key))
      return this._baked.get(key);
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
            for (let p = 0;p < 5; p++) {
              const px = p === 4 ? tw2 / 2 : p & 1 ? tw2 : 0;
              const py = p === 4 ? th2 / 2 : p & 2 ? th2 : 0;
              y.moveTo(px + dr, py);
              y.arc(px, py, dr, 0, TAU2);
            }
            y.fill();
            fillStyle = x.createPattern(tc, "repeat") || color;
          }
        }
        x.fillStyle = fillStyle;
        x.fillText(text, cx, cy);
      } else
        c = null;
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
    for (let i = 0;i < fx.n; i++) {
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
    for (let i = 0;i < 8; i++) {
      const a = pins[i * 3];
      const l = R * pins[i * 3 + 1];
      const pw = pins[i * 3 + 2];
      if (l <= r0)
        continue;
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
      for (let i = 0;i < fx.nt; i++) {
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
      for (let i = 0;i < fx.nt; i++) {
        const up = tips[i * 3 + 2];
        if (up <= 4)
          continue;
        ctx.beginPath();
        ctx.ellipse(tips[i * 3], tips[i * 3 + 1] + up * 0.2, up * 0.2 + 1.4, up * 0.34, 0, 0, TAU2);
        ctx.fill();
      }
      ctx.restore();
    }
    const d = fx.drops;
    const g = fx.gravity;
    const st = this._style;
    st.lineWidth = 1;
    st.line = pal.line;
    st.shade = pal.shade;
    st.fill = pal.fill;
    for (let i = 0;i < fx.nd; i++) {
      const dl = d[i * 4 + 3];
      if (t >= dl)
        continue;
      const a = d[i * 4];
      const v = d[i * 4 + 1];
      const r = d[i * 4 + 2] * (1 - easeIn(clamp01((t / dl - 0.6) / 0.4)));
      if (r <= 0.5)
        continue;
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
    if (head - tail < 0.01)
      return;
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
    if (!(sc > 0))
      return;
    ctx.translate(fx.x + Math.sin(t * 31 + fx.ph) * 0.8, fx.y + Math.cos(t * 27 + fx.ph) * 0.8);
    ctx.rotate(fx.rot + Math.sin(t * 6) * 0.03);
    const c = fx.canvas;
    if (c) {
      ctx.drawImage(c, -c.width / 2 * sc, -c.height / 2 * sc, c.width * sc, c.height * sc);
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
    if (fx.fadeIn > 0)
      pw *= clamp01(t / fx.fadeIn);
    if (fx.life !== Infinity && fx.fadeOut > 0)
      pw *= clamp01((fx.life - t) / fx.fadeOut);
    if (!(pw > 0))
      return;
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
    const cr = len * (0.42 + 0.08 * Math.sin(t * 2.2 + s) + 0.06 * flicker);
    if (cr > 0) {
      ctx.globalAlpha = 0.1 * pw;
      ctx.fillStyle = fx.outer;
      ctx.beginPath();
      ctx.arc(x, y, cr, 0, TAU2);
      ctx.fill();
      ctx.globalAlpha = 0.18 * pw;
      ctx.fillStyle = fx.mid;
      ctx.beginPath();
      ctx.arc(x, y, cr * 0.62, 0, TAU2);
      ctx.fill();
      ctx.globalAlpha = 0.4 * pw;
      ctx.fillStyle = fx.core;
      ctx.beginPath();
      ctx.arc(x, y, cr * 0.3, 0, TAU2);
      ctx.fill();
    }
    const N = fx.nTongues;
    for (let i = 0;i < N; i++) {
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
    const E = fx.nEmbers;
    const emb = fx.emb;
    for (let i = 0;i < E; i++) {
      const r1 = emb[i * 2];
      const r2 = emb[i * 2 + 1];
      const q = t * (0.35 + 0.3 * r1) + r2;
      const lf = q - Math.floor(q);
      const d = len * (0.25 + 1.5 * lf);
      const side = (r1 - 0.5) * spread * 1.6 * d + Math.sin(t * 2 + i) * len * 0.05 * lf;
      const a = Math.sin(Math.PI * lf) * (0.35 + 0.4 * r2) * pw;
      if (!(a > 0))
        continue;
      const rr = fx.emberSize * (1.2 - 0.6 * lf) * (0.7 + r1);
      ctx.globalAlpha = a;
      ctx.fillStyle = lf < 0.4 ? fx.core : fx.mid;
      ctx.beginPath();
      ctx.arc(x + dx * d + nx * side, y + dy * d + ny * side - lf * len * 0.15, Math.max(0.5, rr), 0, TAU2);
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

// packages/fsm-2d/index.js
var FSM2D_CORE_ORDER = [
  "core/runtime.js",
  "core/actions-core.js",
  "core/actions-data.js",
  "core/actions-object.js",
  "core/physics.js",
  "core/components.js",
  "core/actions-scene.js",
  "core/actions-motion.js",
  "core/actions-media.js",
  "core/actions-hero.js",
  "core/animator.js",
  "core/encounter.js"
];
function normalizeCatalog2D(rawCatalog, { basePath = "/" } = {}) {
  const entries = rawCatalog?.bosses || rawCatalog?.encounters || [];
  return entries.map((b) => ({
    id: b.id,
    name: b.name,
    icon: b.icon,
    runtime: "fsm-2d",
    basePath,
    arenas: b.arenas,
    modes: b.modes,
    scripts: b.scripts,
    dataDriven: (b.scripts || []).some((s) => s.includes("3a.2d.js") || s.includes("runtime.js"))
  }));
}
export {
  streamAssetPack,
  springStep as springStep2D,
  smoothDamp,
  ring as ring2D,
  renderReanimThumbnail,
  polygonHitsRect2D,
  polygonHitsCircle2D,
  pointInPolygon2D,
  pickCameraLockArea,
  openAssetPack,
  normalizeCatalog2D,
  loadImageWithFallback,
  drawNoodleLimb as drawNoodleLimb2D,
  drawCelShape as drawCelShape2D,
  beat as beat2D,
  applyLayeredDamage,
  WallSlideFSM2D,
  VectorProjectile2DSystem,
  SynthAudioBus,
  SpriteVfxPool2D,
  SpriteAnim2D,
  SakugaFx2D,
  ReanimPlayer,
  ProjectileRegistry2D,
  Projectile2DSystem,
  Platformer2DController,
  LaneGrid2D,
  GroundSprintFSM2D,
  FloatingFeedback2D,
  FSM2D_CORE_ORDER,
  EASE_2D,
  DashFSM2D,
  CollectiblePool2D,
  ClipVoice,
  ChargeSlashFSM2D,
  CardDeckBar,
  Camera2DFx,
  ArenaCamera2D,
  AirSprintFSM2D,
  AirMoveFSM2D
};
