// 2D sprite frame-animation player, pooled VFX bursts, polygon melee hit-testing,
// and trauma-based Camera2DFx (screen shake, hitstop freeze, look-ahead, parallax scroll).
// Extracted from Hollow Knight: Silksong 2D combat renderer.
import { smoothDamp, pickCameraLockArea } from "../render/camera-2d.js";

/** Point-in-polygon ray casting test for 2D slash arcs (`poly = [[x,y], ...]`). */
export function pointInPolygon2D(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distPointToSegSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 1e-12 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy);
}

/** Tests whether a 2D polygon overlaps a circle `(cx, cy, r)`. */
export function polygonHitsCircle2D(poly, cx, cy, r) {
  if (!poly?.length) return false;
  if (pointInPolygon2D(cx, cy, poly)) return true;
  const r2 = r * r;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if (distPointToSegSq(cx, cy, poly[j][0], poly[j][1], poly[i][0], poly[i][1]) <= r2) {
      return true;
    }
  }
  return false;
}

/** Tests whether a 2D polygon overlaps an axis-aligned rectangle `{ left, right, top, bottom }`. */
export function polygonHitsRect2D(poly, rect) {
  if (!poly?.length) return false;
  // Quick AABB reject
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [x, y] = poly[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (maxX < rect.left || minX > rect.right || maxY < rect.top || minY > rect.bottom) return false;

  // Any vertex inside rect
  for (let i = 0; i < poly.length; i++) {
    const [x, y] = poly[i];
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return true;
  }
  // Any rect corner inside polygon
  const corners = [
    [rect.left, rect.top],
    [rect.right, rect.top],
    [rect.right, rect.bottom],
    [rect.left, rect.bottom],
  ];
  for (const [cx, cy] of corners) {
    if (pointInPolygon2D(cx, cy, poly)) return true;
  }
  // Center fallback for thin polygons crossing rect
  const rcx = (rect.left + rect.right) * 0.5;
  const rcy = (rect.top + rect.bottom) * 0.5;
  const rad = Math.min(rect.right - rect.left, rect.bottom - rect.top) * 0.5;
  return polygonHitsCircle2D(poly, rcx, rcy, rad);
}

/**
 * Frame-sequence sprite animation player with loop/hold-last, LoopSection (`loopStart`),
 * fixed-frame holds & frame event hooks.
 *
 * Clips: `{ frames, fps?, loop?, loopStart?, events? }`. A looping clip plays frame 0 once, then
 * wraps back to `loopStart` after the last frame (tk2d's LoopSection; e.g. NeedleThrow 0-3 then 1-3).
 */
export class SpriteAnim2D {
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

  /** Holds an explicit frame (e.g. a cutscene clip driven outside the animator); update() keeps it. */
  setFrame(index) {
    const clip = this.clips[this.clipName];
    if (!clip?.frames?.length) return this.currentFrame;
    this.fixedFrame = Math.max(0, Math.min(clip.frames.length - 1, index | 0));
    this.frameIndex = this.fixedFrame;
    return this.currentFrame;
  }

  /** Returns control to the clip clock after setFrame(). */
  releaseFrame() {
    this.fixedFrame = null;
  }

  update(dt, onEvent = null) {
    const clip = this.clips[this.clipName];
    if (!clip || !clip.frames?.length) return this.currentFrame;
    const count = clip.frames.length;
    if (this.fixedFrame != null) {
      this.frameIndex = Math.min(this.fixedFrame, count - 1);
      return this.currentFrame;
    }
    if (this.finished) return this.currentFrame;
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
    if (!clip?.frames?.length) return null;
    return clip.frames[Math.min(this.frameIndex, clip.frames.length - 1)];
  }
}

/** Manages one-shot 2D sprite VFX bursts (slashes, dust puffs, roar rings, hit sparks). */
export class SpriteVfxPool2D {
  constructor() {
    this.active = [];
  }

  spawn({ frames, x, y, fps = 18, scale = 1, rotation = 0, flipX = false, flipY = false, alpha = 1, fadeOut = true, layer = "front" }) {
    if (!frames?.length) return null;
    const fx = { frames, x, y, fps, scale, rotation, flipX, flipY, alpha, fadeOut, layer, time: 0, frameIndex: 0, alive: true };
    this.active.push(fx);
    return fx;
  }

  update(dt) {
    for (let i = this.active.length - 1; i >= 0; i--) {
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

/**
 * 2D action camera with smoothDamp look-ahead, lock-area clamping, trauma-based directional screen shake,
 * hitstop freeze counter, and parallax scroll helper.
 */
export class Camera2DFx {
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

  /**
   * Advances hitstop, follow damping, lock-area clamping, and shake decay.
   * Returns `{ frozen, x, y, renderX, renderY }`.
   */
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
        if (area.minX != null) desiredX = Math.max(area.minX, desiredX);
        if (area.maxX != null) desiredX = Math.min(area.maxX, desiredX);
        if (area.minY != null) desiredY = Math.max(area.minY, desiredY);
        if (area.maxY != null) desiredY = Math.min(area.maxY, desiredY);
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
      renderY: this.y + this.shakeOffsetY,
    };
  }

  /** Computes parallax screen offset for a background/foreground layer with scroll factor `factor`. */
  parallaxOffset(factor = 0.5) {
    return {
      x: -(this.x + this.shakeOffsetX) * factor,
      y: -(this.y + this.shakeOffsetY) * factor,
    };
  }
}
