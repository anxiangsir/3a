// Skeletal clip & montage player: named section jumps, play-rate windows, 3-axis & terrain-landing root-motion scaling,
// UE notify-to-interval normalization, virtual socket binding, O(1) indexed timeline events, and bundle merging.
import * as THREE from "three";
import { wrapAngle } from "./math.js";

function sampleRM(rm, t, out) {
  const s = rm.samples, n = s.length;
  if (!n) return out.set(0, 0, 0, 0);
  const f = Math.max(0, t * rm.fps);
  const i = Math.min(Math.floor(f), n - 1);
  const j = Math.min(i + 1, n - 1);
  const a = Math.min(f - i, 1);
  const p = s[i], q = s[j];
  return out.set(
    p[0] + (q[0] - p[0]) * a,
    p[1] + (q[1] - p[1]) * a,
    p[2] + (q[2] - p[2]) * a,
    p[3] + (q[3] - p[3]) * a,
  );
}

const _a = new THREE.Vector4();
const _b = new THREE.Vector4();
const _rmTmp = new THREE.Vector4();
const _seg = new THREE.Vector4();
const _ta = new THREE.Vector4();
const _tb = new THREE.Vector4();
const _d = new THREE.Vector3();
const _local = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _scaleVec = new THREE.Vector3();
const _unitScale = new THREE.Vector3(1, 1, 1);
const _lat = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const EMPTY_EVENTS = Object.freeze([]);
const PURE = "EAMScaleType::UsePureScale";
const MOVE_SCALE_TYPES = new Set(["moveScale", "rootMotionScale", "pureScale", PURE]);
const EVENT_INDEX_CACHE = new WeakMap();

/**
 * Idempotent normalization: promotes key montage notifies in `clip.notifies`
 * (`BANS_GSAttackState`, `BANS_GSSwitchMovementMode`, `BANS_GSCloseGravity`, `BANS_GSMagicWindow`, `BANS_GSAddBuffByID`)
 * into unified interval `events`.
 */
export function normalizeClipMeta(meta) {
  if (!meta || meta._normalized) return meta;
  meta._normalized = true;
  const evs = (meta.events ??= []);
  const hasSame = (type, start, end) =>
    evs.some((e) => e.type === type && Math.abs((e.start ?? 0) - start) < 1e-3 && Math.abs((e.end ?? 0) - end) < 1e-3);

  let changed = false;
  for (let idx = 0; idx < (meta.notifies?.length ?? 0); idx++) {
    const n = meta.notifies[idx];
    const s = n.start ?? 0, e = n.end ?? s, p = n.props || {};
    if (n.class === "BANS_GSAttackState" && e > s) {
      const asStart = s < 0.005 ? 0 : s;
      const asEnd = meta.duration && meta.duration - e < 0.005 ? meta.duration : e;
      if (!hasSame("attackState", asStart, asEnd)) {
        evs.push({ type: "attackState", start: asStart, end: asEnd, enableMove: !!p.EnableMove, keepMMRunning: !!p.KeepMMRunning, notify: idx });
        changed = true;
      }
    } else if (n.class === "BANS_GSSwitchMovementMode" && p.MovementMode === "EMovementMode::MOVE_Flying" && e > s) {
      const hasVertRM = meta.rootMotion?.samples?.some((smp) => Math.abs(smp[1]) > 0.05);
      if (hasVertRM && !hasSame("flying", s, e)) {
        evs.push({ type: "flying", start: s, end: e, mode: "MOVE_Flying", notify: idx });
        changed = true;
      }
    } else if (n.class === "BANS_GSCloseGravity" && e > s && !hasSame("flying", s, e)) {
      evs.push({ type: "flying", start: s, end: e, mode: "CloseGravity", notify: idx });
      changed = true;
    } else if (n.class === "BANS_GSMagicWindow" && e > s && !hasSame("magicWindow", s, e)) {
      evs.push({ type: "magicWindow", start: s, end: e, whitelist: p.SkillWhiteList || null, notify: idx });
      changed = true;
    } else if (n.class === "BANS_GSAddBuffByID" && e > s && p.BuffID != null) {
      // UseBuffDescDuration: the buff outlives the notify window with its buff-table duration (`persist`)
      const persist = !!p.UseBuffDescDuration;
      const existing = evs.find((x) => x.type === "buff" && (x.buffId ?? x.buff) === p.BuffID && Math.abs((x.start ?? 0) - s) < 1e-3);
      if (existing) {
        existing.buffId ??= p.BuffID;
        existing.buff ??= p.BuffID;
        if (persist && !existing.persist) {
          existing.persist = true;
          changed = true;
        }
      } else {
        evs.push({ type: "buff", start: s, end: e, buffId: p.BuffID, buff: p.BuffID, notify: idx, ...(persist ? { persist } : {}) });
        changed = true;
      }
    }
  }
  if (changed) EVENT_INDEX_CACHE.delete(meta);
  return meta;
}

function getEventIndex(meta) {
  const ev = meta?.events;
  if (!ev?.length) return null;
  let cached = EVENT_INDEX_CACHE.get(meta);
  if (cached && cached.ref === ev && cached.len === ev.length) return cached;
  const byType = new Map();
  const indexedByType = new Map();
  const rateEvents = [];
  const moveScaleEvents = [];
  const boundsSet = new Set();
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    const t = e.type;
    let list = byType.get(t);
    if (!list) byType.set(t, (list = []));
    list.push(e);
    let idxList = indexedByType.get(t);
    if (!idxList) indexedByType.set(t, (idxList = []));
    idxList.push({ event: e, key: t + i, at: e.time ?? e.start });
    if (t === "speedRate" || t === "playRate") rateEvents.push(e);
    if (MOVE_SCALE_TYPES.has(t)) {
      moveScaleEvents.push({ event: e, idx: i });
      if (e.start != null) boundsSet.add(e.start);
      if (e.end != null) boundsSet.add(e.end);
    }
  }
  const moveScaleBounds = Float64Array.from(boundsSet).sort();
  cached = { ref: ev, len: ev.length, byType, indexedByType, rateEvents, moveScaleEvents, moveScaleBounds };
  EVENT_INDEX_CACHE.set(meta, cached);
  return cached;
}

/**
 * Computes root-motion scaling for a move-scale window (`BANS_GSCalcAMScale` / `UsePureScale`).
 * `targetOrDist` accepts either a world `Vector3` target position or a numeric surface distance.
 */
export function targetMoveScale(animator, e, targetOrDist, fallbackClamp) {
  if (e.type === "pureScale" || e.type === PURE || e.mode === PURE ||
      (e.pureScale != null && e.type !== "moveScale" && e.type !== "rootMotionScale")) {
    return e.pureScale ?? e.pure ?? 1;
  }
  if (targetOrDist == null) return 1;
  if (typeof targetOrDist === "number") {
    const anim = animator.forwardMotion(e.start, e.end);
    if (Math.abs(anim) < 1e-3) return 1;
    const maxW = e.maxRate ?? e.max ?? 0;
    const minW = e.minRate ?? e.min ?? 0;
    const max = maxW > 0 ? maxW : fallbackClamp?.max ?? Infinity;
    const min = minW > 0 ? minW : fallbackClamp?.min ?? 0;
    const want = Math.max(0, targetOrDist + (e.moveOffset ?? e.offset ?? 0));
    return Math.min(max, Math.max(min, want / anim));
  }
  const dist = Math.max(
    0,
    Math.hypot(targetOrDist.x - animator.position.x, targetOrDist.z - animator.position.z) + (e.moveOffset ?? e.offset ?? 0),
  );
  const travel = animator.rootTravel(e.start, e.end);
  const rate = travel > 1e-3 ? dist / travel : 1;
  const maxW = e.maxRate ?? e.max ?? 0;
  const minW = e.minRate ?? e.min ?? 0;
  const max = maxW > 0 ? maxW : fallbackClamp?.max ?? Infinity;
  const min = minW > 0 ? minW : fallbackClamp?.min ?? 0;
  return Math.max(min, Math.min(max, rate));
}

export class Animator {
  constructor(gltf, anims, name = "actor") {
    this.name = name;
    this.anims = anims;
    this.root = new THREE.Group();
    this.root.name = name;
    this.model = gltf.scene;
    const f = anims?.forward || [0, 0, 1];
    this.modelYaw = -Math.atan2(f[0], f[2]);
    this.model.rotation.y = this.modelYaw;
    this.root.add(this.model);
    this.model.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.frustumCulled = false;
      }
    });
    this.mixer = new THREE.AnimationMixer(this.model);
    this.clips = new Map((gltf.animations || []).map((c) => [c.name, c]));
    this.bones = new Map();
    this.model.traverse((o) => {
      if (o.name && !this.bones.has(o.name)) this.bones.set(o.name, o);
    });
    this._bindSockets(anims?.sockets, anims?.socketAliases);
    for (const m of Object.values(anims?.clips || {})) normalizeClipMeta(m);
    this.yaw = 0;
    this.cur = null;
    this.missing = new Set();
    this.moveScaleRate = null;
    this.landingScaleRate = null;
  }

  /**
   * Resolves socket names to nodes: `sockets` (`{ name, bone }`) ride on their bone, and `aliases`
   * (`{ referencedName: actualNodeName }`) cover event names whose case differs from the node name.
   */
  _bindSockets(sockets, aliases) {
    for (const s of sockets || []) {
      if (s.name && s.bone && !this.bones.has(s.name) && this.bones.has(s.bone)) {
        this.bones.set(s.name, this.bones.get(s.bone));
      }
    }
    for (const [name, actual] of Object.entries(aliases || {})) {
      const node = this.bones.has(name) ? null : this.bone(actual);
      if (node) this.bones.set(name, node);
    }
    if (this.bones.has("root") && !this.bones.has("FX_comboc_z_01_smoke")) {
      this.bones.set("FX_comboc_z_01_smoke", this.bones.get("root"));
    }
  }

  get position() { return this.root.position; }
  forward(out = new THREE.Vector3()) { return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }
  has(name) { return this.clips.has(name); }
  meta(name) { return this.anims.clips?.[name]; }
  duration(name) { const m = this.meta(name); return m?.duration ?? this.clips.get(name)?.duration ?? 0; }

  /** Merges an animation-only glTF bundle and its metadata document onto the current skeleton. */
  addAnimations(gltf, doc) {
    for (const c of gltf.animations || []) this.clips.set(c.name, c);
    for (const m of Object.values(doc?.clips || {})) normalizeClipMeta(m);
    this._bindSockets(doc?.sockets, doc?.socketAliases);
    this.anims.clips = { ...this.anims.clips, ...(doc?.clips || {}) };
  }

  bone(name) {
    if (!name) return null;
    return this.bones.get(name) || this.bones.get(THREE.PropertyBinding.sanitizeNodeName(name)) || null;
  }

  bonePos(name, out = new THREE.Vector3()) {
    const b = this.bone(name);
    if (!b) return null;
    return b.getWorldPosition(out);
  }

  /** World position of `local` (metres, in the frame of bone/socket `name`, falling back to `this.model`) rotated without scale. */
  socketPoint(name, local, out = new THREE.Vector3()) {
    const b = this.bone(name) || this.model;
    b.getWorldQuaternion(_q);
    return b.getWorldPosition(out).add(_local.copy(local).applyQuaternion(_q));
  }

  play(name, opts = {}) {
    const clip = this.clips.get(name);
    if (!clip) {
      if (!this.missing.has(name)) {
        this.missing.add(name);
        console.warn(`[${this.name}] missing clip ${name}`);
      }
      return false;
    }
    const meta = this.meta(name) || {};
    const loop = opts.loop ?? !!meta.loop;
    const speed = (opts.speed ?? 1) * (meta.rateScale || 1);
    const fade = opts.fade ?? 0.12;
    const action = this.mixer.clipAction(clip);
    const prevC = this.cur;
    const prev = prevC?.action;
    if (prev && prev !== action) prev.timeScale = prevC.speed * (prevC.rate || 1);
    if (fade <= 0) {
      this.mixer.stopAllAction();
      // Nothing is scheduled against the mixer clock any more, so it restarts here: poses after a hard cut (the
      // brains' reset) then do not depend on how long the mixer has run, which keeps a reset-and-replay bit-identical.
      this.mixer.time = 0;
    }
    action.reset();
    action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    action.clampWhenFinished = true;
    action.timeScale = 0;
    action.enabled = true;
    action.setEffectiveWeight(1);

    const sections = !loop && meta.sections?.length ? meta.sections : null;
    let secIdx = -1;
    let start = opts.start ?? 0;
    if (sections) {
      secIdx = opts.section ? sections.findIndex((s) => s.name === opts.section) : 0;
      if (secIdx < 0) secIdx = 0;
      if (opts.start == null) start = sections[secIdx].start;
    }
    action.time = start;
    if (prev && prev !== action && fade > 0) action.crossFadeFrom(prev, fade, false);
    else if (prev && prev !== action) prev.stop();
    action.play();

    this.cur = {
      name,
      action,
      meta,
      time: start,
      prev: start,
      speed,
      rate: 1,
      loop,
      duration: meta.duration ?? clip.duration,
      sections,
      secIdx,
      rm: opts.rootMotion === false ? null : meta.rootMotion || null,
      onEnd: opts.onEnd || null,
      ended: false,
      fired: new Set(),
      moveRates: new Map(),
      stamp: (this.playCount = (this.playCount || 0) + 1),
    };
    return true;
  }

  jumpToSection(name) {
    const c = this.cur;
    if (!c?.sections) return false;
    const i = c.sections.findIndex((s) => s.name === name);
    if (i < 0) return false;
    c.secIdx = i;
    c.time = c.prev = c.sections[i].start;
    return true;
  }

  isPlaying(name) { return this.cur?.name === name && !this.cur.ended; }
  get clipTime() { return this.cur?.time ?? 0; }
  get clipName() { return this.cur?.name ?? null; }
  get clipProgress() { return this.cur ? this.cur.time / Math.max(this.cur.duration, 1e-6) : 0; }
  setSpeed(s) { if (this.cur) this.cur.speed = s * (this.cur.meta.rateScale || 1); }

  rateAt(t) {
    const idx = getEventIndex(this.cur?.meta);
    if (!idx || !idx.rateEvents.length) return 1;
    let r = 1;
    const list = idx.rateEvents;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (t >= e.start && t < e.end && e.rate > 0) r *= e.rate;
    }
    return r;
  }

  update(dt, outDelta) {
    outDelta.set(0, 0, 0, 0);
    const c = this.cur;
    if (!c) { this.mixer.update(dt); return outDelta; }
    c.prev = c.time;
    c.rate = this.rateAt(c.time);
    let t = c.time + dt * c.speed * c.rate;
    let jumped = null;
    let finished = false;
    if (c.sections) {
      const s = c.sections[c.secIdx];
      const segEnd = Math.min(s.end, c.duration);
      if (t >= segEnd) {
        const ni = s.next ? c.sections.findIndex((x) => x.name === s.next) : -1;
        if (ni >= 0) {
          const ns = c.sections[ni];
          if (Math.abs(ns.start - segEnd) > 1e-3) jumped = { from: segEnd, to: ns.start, over: t - segEnd };
          c.secIdx = ni;
        } else {
          t = segEnd;
          finished = true;
        }
      }
    }
    let wrapped = false;
    if (jumped) t = jumped.to + jumped.over;
    else if (c.loop) {
      if (t >= c.duration) {
        t %= Math.max(c.duration, 1e-6);
        wrapped = true;
        c.fired.clear();
      }
    } else if (t >= c.duration) {
      t = c.duration;
      finished = true;
    }
    c.time = t;
    c.action.time = t;
    this.mixer.update(dt);
    if (c.rm && dt > 0) {
      if (wrapped || jumped) {
        const e1 = wrapped ? c.duration : jumped.from;
        const s2 = wrapped ? 0 : jumped.to;
        this._rmSpan(c, c.prev, e1, outDelta);
        this._rmSpan(c, s2, t, _rmTmp);
        outDelta.add(_rmTmp);
      } else {
        this._rmSpan(c, c.prev, t, outDelta);
      }
    }
    if (jumped) c.prev = jumped.to;
    if (!c.loop && !c.ended && finished) {
      c.ended = true;
      const cb = c.onEnd;
      c.onEnd = null;
      if (cb) cb(this);
    }
    return outDelta;
  }

  /** Splits `[t0, t1]` across pre-sorted move-scale window boundaries with zero allocations. */
  _rmSpan(c, t0, t1, out) {
    out.set(0, 0, 0, 0);
    if (t1 <= t0) return out;
    const bounds = getEventIndex(c.meta)?.moveScaleBounds;
    if (!bounds || !bounds.length) {
      const sv = this.moveScaleVecAt(c, 0.5 * (t0 + t1));
      return this._rmDelta(sampleRM(c.rm, t0, _a), sampleRM(c.rm, t1, _b), out, sv);
    }
    let cur = t0;
    for (let i = 0; i < bounds.length; i++) {
      const b = bounds[i];
      if (b <= cur + 1e-6) continue;
      if (b >= t1 - 1e-6) break;
      const sv = this.moveScaleVecAt(c, 0.5 * (cur + b));
      this._rmDelta(sampleRM(c.rm, cur, _a), sampleRM(c.rm, b, _b), _seg, sv);
      out.add(_seg);
      cur = b;
    }
    if (t1 - cur >= 1e-6) {
      const sv = this.moveScaleVecAt(c, 0.5 * (cur + t1));
      this._rmDelta(sampleRM(c.rm, cur, _a), sampleRM(c.rm, t1, _b), _seg, sv);
      out.add(_seg);
    }
    return out;
  }

  /** Scale factors `(scaleFwd, scaleUp, scaleLat)` at montage time `t` (`All`, `AxisX`, `AxisY`, `AxisZLanding`). */
  moveScaleVecAt(c, t, out = _scaleVec) {
    out.set(1, 1, 1);
    const idx = getEventIndex(c.meta);
    if (!idx || !idx.moveScaleEvents.length) return out;
    const list = idx.moveScaleEvents;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const e = item.event;
      if (t < e.start || t >= e.end) continue;
      const ax = e.axis || "EAMScaleRateAxis::AxisX";
      if (ax.endsWith("AxisZLanding")) {
        if (!this.landingScaleRate) continue;
        if (!c.moveRates.has(item.idx)) c.moveRates.set(item.idx, this.landingScaleRate(e, c));
        out.y *= c.moveRates.get(item.idx);
        continue;
      }
      if (ax.endsWith("AxisZ")) continue;
      if (!c.moveRates.has(item.idx)) {
        c.moveRates.set(item.idx, this.moveScaleRate ? this.moveScaleRate(e, c) : targetMoveScale(this, e, null));
      }
      const s = c.moveRates.get(item.idx);
      if (ax.endsWith("::All") || ax.endsWith("::AllByScaleRateAxisX")) out.multiplyScalar(s);
      else if (ax.endsWith("::AxisX")) out.x *= s;
      else if (ax.endsWith("::AxisY")) out.z *= s;
    }
    return out;
  }

  moveScaleAt(c, t) {
    return this.moveScaleVecAt(c, t).x;
  }

  forwardMotion(t0, t1) {
    const c = this.cur;
    if (!c?.rm) return 0;
    sampleRM(c.rm, t0, _ta);
    sampleRM(c.rm, t1, _tb);
    const f = this.anims?.forward || [0, 0, 1];
    return (_tb.x - _ta.x) * f[0] + (_tb.y - _ta.y) * f[1] + (_tb.z - _ta.z) * f[2];
  }

  /** Horizontal (model XZ) root travel inside `[t0, t1]` of the current clip. */
  rootTravel(t0, t1) {
    const c = this.cur;
    if (!c?.rm) return 0;
    sampleRM(c.rm, t0, _ta);
    sampleRM(c.rm, t1, _tb);
    return Math.hypot(_tb.x - _ta.x, _tb.z - _ta.z);
  }

  /** Vertical root-motion delta `y(t1) - y(t0)` of the current clip. */
  rootVerticalDelta(t0, t1) {
    const c = this.cur;
    if (!c?.rm) return 0;
    sampleRM(c.rm, t0, _ta);
    sampleRM(c.rm, t1, _tb);
    return _tb.y - _ta.y;
  }

  _rmDelta(a, b, out, sv = _unitScale) {
    _d.set(b.x - a.x, b.y - a.y, b.z - a.z);
    if (typeof sv === "number") sv = _scaleVec.set(sv, 1, 1);
    const f = this.anims?.forward || [0, 0, 1];
    _fwd.set(f[0], f[1], f[2]);
    _lat.set(-f[2], 0, f[0]);
    if (sv.x !== 1) _d.addScaledVector(_fwd, _d.dot(_fwd) * (sv.x - 1));
    if (sv.y !== 1) _d.y *= sv.y;
    if (sv.z !== 1) _d.addScaledVector(_lat, _d.dot(_lat) * (sv.z - 1));
    _d.applyAxisAngle(THREE.Object3D.DEFAULT_UP, -a.w + this.modelYaw + this.yaw);
    return out.set(_d.x, _d.y, _d.z, b.w - a.w);
  }

  rootMotionRemaining() {
    const c = this.cur;
    if (!c?.rm) return 0;
    sampleRM(c.rm, c.time, _a);
    sampleRM(c.rm, c.duration, _b);
    return Math.hypot(_b.x - _a.x, _b.z - _a.z);
  }

  events(type) {
    const idx = getEventIndex(this.cur?.meta);
    return idx?.byType.get(type) ?? EMPTY_EVENTS;
  }

  firstActiveEvent(type) {
    const c = this.cur;
    const list = getEventIndex(c?.meta)?.byType.get(type);
    if (!list) return null;
    const t = c.time;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.start != null && t >= e.start && t < (e.end ?? e.start)) return e;
    }
    return null;
  }

  activeEvents(type, out = null) {
    if (out) out.length = 0;
    const c = this.cur;
    const list = getEventIndex(c?.meta)?.byType.get(type);
    if (!list) return out || EMPTY_EVENTS;
    const t = c.time;
    let res = out;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.start != null && t >= e.start && t < (e.end ?? e.start)) {
        if (!res) res = [];
        res.push(e);
      }
    }
    return res || EMPTY_EVENTS;
  }

  inEvent(type) {
    return this.firstActiveEvent(type) !== null;
  }

  crossed(type, out = null) {
    if (out) out.length = 0;
    const c = this.cur;
    const list = getEventIndex(c?.meta)?.indexedByType.get(type);
    if (!list) return out || EMPTY_EVENTS;
    let res = out;
    const t = c.time;
    const prev = c.prev;
    const wrapped = prev > t;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const at = item.at;
      if (at != null && !c.fired.has(item.key) && t >= at && (prev <= at || wrapped)) {
        c.fired.add(item.key);
        if (!res) res = [];
        res.push(item.event);
      }
    }
    return res || EMPTY_EVENTS;
  }

  setYaw(y) {
    this.yaw = wrapAngle(y);
    this.root.rotation.y = this.yaw;
  }
}

export { Animator as Character };
