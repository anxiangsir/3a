// Spatial 3D Web Audio sound bank player and staged dynamic BGM controller.
// Polls timeline audio notifies across every Actor in CombatWorld and reacts to EventBus fight lifecycle events.
import * as THREE from "three";

const DECODE_RATE = 32000;
const MAX_VOICES = 40;
const MAKEUP = 2.5;
const LATE = 0.15;
const _p = new THREE.Vector3();
const _f = new THREE.Vector3();
const _u = new THREE.Vector3();

function deepFind(o, key) {
  if (!o || typeof o !== "object") return undefined;
  if (key in o) return o[key];
  for (const v of Object.values(o)) {
    const r = deepFind(v, key);
    if (r !== undefined) return r;
  }
  return undefined;
}

function curveGain(pts, d) {
  if (!pts?.length) return 1;
  if (d <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    if (d <= x1) {
      const [x0, y0] = pts[i - 1];
      return y0 + ((y1 - y0) * (d - x0)) / Math.max(x1 - x0, 1e-6);
    }
  }
  return pts[pts.length - 1][1];
}

export class AudioSystem {
  constructor(world, manifest, { dir = "assets/audio/", defaultFootstepKey = null, muteLabels = null } = {}) {
    this.world = world;
    this.dir = dir;
    this.m = manifest || null;
    this.defaultFootstepKey = defaultFootstepKey;
    this.muteLabels = muteLabels || { muted: "Muted", unmuted: "Audio On" };
    this.events = this.m?.events || {};
    this.volume = 0.8;
    this.muted = false;
    this.ctx = null;
    this.loaded = false;
    this.loadError = null;
    this.buffers = new Map();
    this.voices = [];
    this.lastVariant = new Map();
    this.cueCache = new WeakMap();
    this.tracked = new Set();
    this.recent = [];
    this.played = 0;
    this.unmapped = new Map();
    this.bgm = { state: "off", el: {}, buf: {}, gains: {}, cur: null, timers: [] };

    world.events.on("boss:aware", () => { if (this.bgm.state === "off") this.bgmPlay(); });
    world.events.on("fight:end", () => { if (this.bgm.state === "lv1" || this.bgm.state === "lv2") this.bgmStop(); });

    this.ready = this.m
      ? this.load().catch((e) => { this.loadError = String(e?.message || e); console.warn("[3a audio]", e); })
      : null;
  }

  async load() {
    const bgm = this.m.bgm?.pieces || {};
    const fetchBytes = (p) => this.world.assets.fetchBytes(this.dir + p);
    const [pack, ...music] = await Promise.all([
      fetchBytes(this.m.pack),
      ...Object.values(bgm).map((p) => fetchBytes(p.file)),
    ]);
    this.pack = pack;
    this.decoder = new OfflineAudioContext(1, 1, DECODE_RATE);
    const decodeBgm = new OfflineAudioContext(2, 1, 48000);
    const keys = Object.keys(bgm);
    for (let i = 0; i < keys.length; i++) {
      const p = bgm[keys[i]];
      if (p.loop) this.bgm.el[keys[i]] = URL.createObjectURL(new Blob([music[i]], { type: "audio/ogg" }));
      else this.bgm.buf[keys[i]] = await decodeBgm.decodeAudioData(music[i].slice().buffer);
    }
    this.loaded = true;
    this.warm();
  }

  async warm() {
    for (const e of Object.values(this.events)) {
      for (const v of e.v) await this.buffer(v);
    }
  }

  buffer(v) {
    const have = this.buffers.get(v[0]);
    if (have) return have;
    const bytes = this.pack.slice(v[0], v[0] + v[1]);
    const p = this.decoder.decodeAudioData(bytes.buffer).then((b) => { this.buffers.set(v[0], b); return b; });
    this.buffers.set(v[0], p);
    return p;
  }

  unlock() {
    if (!this.ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return;
      const ctx = (this.ctx = new C({ latencyHint: "interactive" }));
      this.master = ctx.createGain();
      this.master.connect(ctx.destination);
      this.limiter = ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -6;
      this.limiter.knee.value = 0;
      this.limiter.ratio.value = 20;
      this.limiter.attack.value = 0.003;
      this.limiter.release.value = 0.12;
      this.limiter.connect(this.master);
      this.mix = ctx.createGain();
      this.mix.gain.value = MAKEUP;
      this.mix.connect(this.limiter);
      this.sfxBus = ctx.createGain();
      this.sfxBus.connect(this.mix);
      this.bgmBus = ctx.createGain();
      this.bgmBus.connect(this.mix);
      this.bgmBus.gain.value = this.m?.bgm?.gain ?? 1;
      this.analysers = {};
      for (const [k, node] of [["master", this.master], ["sfx", this.sfxBus], ["bgm", this.bgmBus]]) {
        const a = ctx.createAnalyser();
        a.fftSize = 2048;
        node.connect(a);
        this.analysers[k] = a;
      }
      this.applyVolume();
    }
    this.ctx.resume();
  }

  applyVolume() { if (this.master) this.master.gain.value = this.muted ? 0 : this.volume; }
  setVolume(v) { this.volume = Math.max(0, Math.min(1, v)); this.applyVolume(); }

  toggleMute() {
    this.muted = !this.muted;
    this.applyVolume();
    this.world.events.emit("toast", {
      text: this.muted ? this.muteLabels.muted : this.muteLabels.unmuted,
      duration: 0.8,
    });
  }

  get running() { return this.ctx?.state === "running" && this.loaded; }

  post(name, at = null, who = "") {
    if (!name) return;
    const bgm = this.m?.bgm?.events;
    if (bgm && name === bgm.play) return void this.bgmPlay();
    if (bgm && name === bgm.lv2) return void this.bgmState("lv2");
    if (bgm && name === bgm.stop) return void this.bgmStop();
    const e = this.events[name];
    if (!e) { this.unmapped.set(name, (this.unmapped.get(name) || 0) + 1); return; }
    if (!this.running) return;
    const n = e.v.length;
    let k = Math.floor(Math.random() * n);
    if (n > 1 && k === this.lastVariant.get(name)) k = (k + 1 + Math.floor(Math.random() * (n - 1))) % n;
    this.lastVariant.set(name, k);
    const c = at?.ch?.cur;
    const entry = {
      t: +this.world.simTime.toFixed(3),
      name,
      who,
      v: k,
      ...(c && { clip: c.name, clipTime: +c.time.toFixed(3) }),
    };
    this.recent.push(entry);
    if (this.recent.length > 300) this.recent.shift();
    this.played++;
    if (e.cat !== "footstep" && e.cat !== "mapped") this.world.log({ ev: "sfx", name, who });
    const b = this.buffers.get(e.v[k][0]);
    if (b instanceof AudioBuffer) this.start(name, e, b, at);
    else {
      const t0 = this.ctx.currentTime;
      this.buffer(e.v[k]).then((buf) => { if (this.ctx.currentTime - t0 < LATE) this.start(name, e, buf, at); });
    }
  }

  stop(name, fade = 0.2) {
    for (const v of this.voices) if (v.name === name) this.fadeOut(v, fade);
  }

  fadeOut(v, fade) {
    if (v.stopped) return;
    const now = this.ctx.currentTime;
    v.g.gain.setValueAtTime(v.g.gain.value, now);
    v.g.gain.linearRampToValueAtTime(0, now + fade);
    v.stopped = true;
    try { v.src.stop(now + fade); } catch { /* ended */ }
  }

  start(name, e, buf, at) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = !!e.loop;
    const g = ctx.createGain();
    src.connect(g);
    let pan = null, fixed = null;
    if (at && e.att) {
      pan = ctx.createPanner();
      pan.panningModel = "equalpower";
      pan.distanceModel = "linear";
      pan.rolloffFactor = 0;
      g.connect(pan);
      pan.connect(this.sfxBus);
      if (at.isVector3) fixed = at.clone();
    } else {
      g.connect(this.sfxBus);
    }
    const voice = { name, e, src, g, pan, at, fixed };
    this.place(voice);
    src.onended = () => {
      const i = this.voices.indexOf(voice);
      if (i >= 0) this.voices.splice(i, 1);
      g.disconnect();
      pan?.disconnect();
    };
    src.start();
    this.voices.push(voice);
    if (this.voices.length > MAX_VOICES) {
      const i = Math.max(0, this.voices.findIndex((x) => !x.e.loop));
      const old = this.voices.splice(i, 1)[0];
      try { old.src.stop(); } catch { /* stopped */ }
    }
  }

  emitter(v, out) {
    if (v.fixed) return out.copy(v.fixed);
    const a = v.at;
    const ch = a.ch || a;
    if (typeof a.bone === "string" && ch.bonePos?.(a.bone, out)) return out;
    out.copy(ch.position);
    out.y += (ch.anims?.height || 1.8) * 0.5;
    return out;
  }

  place(v) {
    if (!v.pan) { v.g.gain.value = v.e.gain; return; }
    const p = this.emitter(v, _p);
    v.pan.positionX.value = p.x;
    v.pan.positionY.value = p.y;
    v.pan.positionZ.value = p.z;
    const d = p.distanceTo(this.world.stage.camera.position);
    v.g.gain.value = v.e.gain * curveGain(v.e.att, d);
  }

  hit(attacker, victim, h, res) {
    if (!this.m) return;
    const isPlayerSide = attacker.team === "player";
    const id = this.hitAudioId(attacker.ch, h?.event) ?? (isPlayerSide ? 1001 : 1301);
    this.hitById(id, isPlayerSide, victim, h?.point, res);
  }

  bulletHit(bulletId, victim, point) {
    const id = this.m?.bullets?.[String(bulletId)];
    if (id) this.hitById(id, false, victim, point, null);
  }

  hitById(id, isPlayerSide, victim, point, res) {
    const map = isPlayerSide ? this.m.playerHitMapping : 0;
    const pre = this.m.hits[`${map}:${id}`] ?? this.m.hits[`0:${id}`];
    if (!pre) { this.unmapped.set(`HitChrAudioID ${id}`, (this.unmapped.get(`HitChrAudioID ${id}`) || 0) + 1); return; }
    let perform = "normal";
    let material = victim?.getHitAudioMaterial?.() || "meat";
    if (victim?.team !== "player") {
      if (res?.bounced) perform = "parry";
      else if (victim?.hasState?.("immobilized")) perform = "immobilizedhit";
      else if (victim?.superArmorWindow?.()) perform = "skillsuperarmor";
      else if (res?.crit) perform = "critical";
    }
    const name = [`${pre}_${perform}_${material}`, `${pre}_${perform}_all`, `${pre}_normal_meat`].find((n) => this.events[n]);
    this.post(name || `${pre}_${perform}_${material}`, point ? point.clone() : victim?.ch || null, "hit");
  }

  hitAudioId(ch, ev) {
    const n = ev && ch?.cur?.meta?.notifies?.[ev.notify];
    if (!n) return null;
    const id = deepFind(n.props, "HitChrAudioID");
    return id > 0 ? id : null;
  }

  effect(id) {
    const st = this.m?.bgm?.effects?.[String(id)];
    if (st) this.bgmState(st.includes("lv2") ? "lv2" : "lv1");
  }

  track(ch) { this.tracked.add(ch); }
  untrack(ch) { this.tracked.delete(ch); }

  cues(meta) {
    let c = this.cueCache.get(meta);
    if (c) return c;
    c = [];
    (meta.notifies || []).forEach((n, i) => {
      const cls = n.class || n.name, p = n.props || {};
      const at = n.start ?? 0;
      if (cls === "AnimNotify_GSFootStep") {
        c.push({ i, at, foot: true, bone: String(p.FootStepType || "").endsWith("RightFoot") ? "foot_r" : "foot_l" });
        return;
      }
      if (cls === "BAN_GSPlayMappedSoundFX") {
        const pos = String(p.EquipPosition || "").split("::").pop();
        c.push({ i, at, name: this.m.mapped[`${pos}:${p.ActionTypeID}`] || `mapped ${pos}:${p.ActionTypeID}`, bone: p.SocketName });
        return;
      }
      const ak = p.AkEvent?.AssetPathName || p.AkEvent?.ObjectPath;
      if (ak) c.push({ i, at, name: ak.split("/").pop().split(".")[0], bone: p.AttachPointName || p.SocketName });
    });
    this.cueCache.set(meta, c);
    return c;
  }

  poll(who, ch) {
    const c = ch?.cur;
    if (!c?.meta?.notifies?.length) return;
    const footMap = this.m.footsteps || {};
    const fallbackFoot = this.defaultFootstepKey ? footMap[this.defaultFootstepKey] : Object.values(footMap)[0];
    for (const q of this.cues(c.meta)) {
      const key = "au" + q.i;
      if (c.fired.has(key) || c.time < q.at || !(c.prev <= q.at || c.prev > c.time)) continue;
      c.fired.add(key);
      const name = q.foot ? (footMap[ch.anims?.id] ?? fallbackFoot) : q.name;
      this.post(name, { ch, bone: q.bone, stamp: c.stamp }, who);
    }
  }

  update() {
    if (this.world.input?.wasPressed("KeyM")) this.toggleMute();
    if (!this.m) return;
    for (const actor of this.world.actors) {
      if (actor.ch) this.poll(actor.id, actor.ch);
    }
    for (const ch of this.tracked) this.poll(ch.name || "unit", ch);
    if (!this.running) return;

    const cam = this.world.stage.camera;
    const L = this.ctx.listener;
    cam.getWorldDirection(_f);
    _u.set(0, 1, 0).applyQuaternion(cam.quaternion);
    if (L.positionX) {
      L.positionX.value = cam.position.x; L.positionY.value = cam.position.y; L.positionZ.value = cam.position.z;
      L.forwardX.value = _f.x; L.forwardY.value = _f.y; L.forwardZ.value = _f.z;
      L.upX.value = _u.x; L.upY.value = _u.y; L.upZ.value = _u.z;
    } else {
      L.setPosition(cam.position.x, cam.position.y, cam.position.z);
      L.setOrientation(_f.x, _f.y, _f.z, _u.x, _u.y, _u.z);
    }
    for (const v of this.voices) {
      if (v.stopped) continue;
      if (v.e.loop && v.at?.stamp != null && v.at.ch.cur?.stamp !== v.at.stamp) {
        this.fadeOut(v, 0.15);
        continue;
      }
      if (v.pan) this.place(v);
    }
  }

  bgmLog(what) { this.world.log({ ev: "bgm", what }); }

  bgmSource(piece) {
    const ctx = this.ctx, b = this.bgm;
    const gain = ctx.createGain();
    gain.connect(this.bgmBus);
    if (b.el[piece]) {
      if (!b.nodes) b.nodes = {};
      let node = b.nodes[piece];
      if (!node) {
        const el = new Audio(b.el[piece]);
        el.loop = true;
        el.preload = "auto";
        node = b.nodes[piece] = { el, src: ctx.createMediaElementSource(el) };
      }
      node.src.disconnect();
      node.src.connect(gain);
      node.el.currentTime = 0;
      node.el.play().catch((e) => console.warn("[3a audio] bgm", e));
      return { piece, gain, stop: () => { node.el.pause(); gain.disconnect(); } };
    }
    const src = ctx.createBufferSource();
    src.buffer = b.buf[piece];
    src.connect(gain);
    src.start();
    return { piece, gain, src, stop: () => { try { src.stop(); } catch { /* ended */ } gain.disconnect(); } };
  }

  bgmSwitch(piece, fade) {
    const ctx = this.ctx, b = this.bgm, now = ctx.currentTime;
    const old = b.cur;
    if (old) {
      old.gain.gain.setValueAtTime(old.gain.gain.value, now);
      old.gain.gain.linearRampToValueAtTime(0, now + fade);
      b.timers.push(setTimeout(old.stop, fade * 1000 + 50));
    }
    const cur = (b.cur = this.bgmSource(piece));
    cur.gain.gain.setValueAtTime(old && fade > 0 ? 0 : 1, now);
    if (old && fade > 0) cur.gain.gain.linearRampToValueAtTime(1, now + fade);
    return cur;
  }

  bgmPlay() {
    if (!this.running || !this.m?.bgm) return;
    this.bgmReset();
    this.bgm.state = "lv1";
    this.bgmLog("play lv1");
    const intro = this.bgmSwitch("lv1Intro", 0);
    intro.src.onended = () => {
      if (this.bgm.state === "lv1" && this.bgm.cur === intro) this.bgmSwitch("lv1Loop", 0);
    };
  }

  bgmState(level) {
    if (!this.running || this.bgm.state === level || this.bgm.state === "off" || this.bgm.state === "stopping") return;
    this.bgm.state = level;
    this.bgmLog("state " + level);
    this.bgmSwitch(level === "lv2" ? "lv2Loop" : "lv1Loop", this.m.bgm.crossfade);
  }

  bgmStop() {
    if (!this.running || this.bgm.state === "off" || this.bgm.state === "stopping") return;
    const bg = this.m.bgm;
    this.bgm.state = "stopping";
    this.bgmLog("stop");
    const outro = this.bgmSwitch("outro", bg.crossfade);
    const t = this.ctx.currentTime + bg.stopDelay;
    outro.gain.gain.setValueAtTime(1, t);
    outro.gain.gain.linearRampToValueAtTime(0, t + bg.stopFade);
    this.bgm.timers.push(setTimeout(() => {
      if (this.bgm.cur === outro) { outro.stop(); this.bgm.cur = null; this.bgm.state = "off"; }
    }, (bg.stopDelay + bg.stopFade) * 1000 + 100));
  }

  bgmReset() {
    const b = this.bgm;
    for (const t of b.timers) clearTimeout(t);
    b.timers = [];
    b.cur?.stop();
    b.cur = null;
    b.state = "off";
  }

  reset() {
    for (const v of this.voices.splice(0)) { try { v.src.stop(); } catch { /* ended */ } }
    if (this.ctx) this.bgmReset();
  }

  rms(bus = "master") {
    const a = this.analysers?.[bus];
    if (!a) return 0;
    const buf = new Float32Array(a.fftSize);
    a.getFloatTimeDomainData(buf);
    let s = 0;
    for (const x of buf) s += x * x;
    return Math.sqrt(s / buf.length);
  }

  debugState() {
    return {
      ctx: this.ctx?.state ?? "none",
      loaded: this.loaded,
      loadError: this.loadError,
      volume: this.volume,
      muted: this.muted,
      events: Object.keys(this.events).length,
      decoded: [...this.buffers.values()].filter((b) => b instanceof AudioBuffer).length,
      voices: this.voices.length,
      played: this.played,
      bgm: { state: this.bgm.state, piece: this.bgm.cur?.piece ?? null },
      rms: {
        master: +this.rms("master").toFixed(4),
        sfx: +this.rms("sfx").toFixed(4),
        bgm: +this.rms("bgm").toFixed(4),
      },
      recent: this.recent.slice(-40),
      unmapped: Object.fromEntries(this.unmapped),
      manifestUnmapped: this.m?.unmapped ?? [],
    };
  }
}
