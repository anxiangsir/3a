// Hollow Knight: Silksong-style arena camera: horizontal follow inside the lock's x range,
// vertical CameraLockArea / CameraRig behaviour (lock transitions, fall look-down, scene floor),
// and optional unit -> pixel conversion. The arena-specific lock-area selection stays with the game.
import { smoothDamp } from "./camera-2d.js";

const DEFAULT_RIG = {
  dampTime: 0.2,
  dampTimeNormal: 0.2,
  dampTimeFalling: 0.03,
  dampTimeSlow: 0.5,
  dampTimeSlower: 0.75,
  slowTime: 0.25,
  sceneMin: [0, -Infinity],
};

/**
 * Arena camera state in arena units. `configure(arena)` binds the arena data;
 * `update(dt, {...})` returns `{ ux, uy, camX, camY, area }` (camX/camY in pixels when
 * `pixelsPerUnit` is set). Pass `area` from the game's lock-area picker.
 */
export class ArenaCamera2D {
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
    snap = false,
  } = {}) {
    const arena = this.arena;
    if (!arena) return this.result();
    const locks = arena.camLocks || {};
    const [lo, hi] = area ? area.cam : (locks[lockKey] || [-Infinity, Infinity]);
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

    const rig = { ...DEFAULT_RIG, ...(arena.cameraRig || {}) };
    const sceneMinY = rig.sceneMin?.[1] ?? -Infinity;
    const clampY = (y, a = area) => Math.max(a.cam[2], Math.min(a.cam[3], y));

    if (snap || !(dt > 0)) {
      // EnterLockZoneInstant: target and camera on the hero, inside the lock.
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
        // CameraTarget.EnterLockZone: a destination the new range moves eases in slowly.
        const now = clampY(heroUy + this.fallOffset);
        const before = this.area ? clampY(heroUy + this.fallOffset, this.area) : now;
        if (now !== before) {
          this.tDampY = Math.abs(before - now) > 9 ? rig.dampTimeSlower : rig.dampTimeSlow;
          this.slowTimer = rig.slowTime;
        }
        this.area = area;
      }
      // CameraTarget.SetDampTime.
      if (this.slowTimer > 0) this.slowTimer -= dt;
      else if (this.tDampY > rig.dampTimeNormal) this.tDampY -= 0.4 * dt;
      else if (this.tDampY < rig.dampTimeNormal) this.tDampY = rig.dampTimeNormal;
      // cState.falling with current_velocity.y < -22: isFalling, look 1 u lower.
      this.falling = !onGround && heroVy > 22 * this.pixelsPerUnit;
      this.fallOffset = this.falling ? Math.max(-1, this.fallOffset - 4 * dt) : 0;
      const dest = clampY(heroUy + this.fallOffset);
      const dy = heroUy - this.heroY;
      if (dy < -0.001 && this.ty > dest) this.ty = Math.max(dest, this.ty + dy);
      if (dy > 0.001 && this.ty < dest) this.ty = Math.min(dest, this.ty + dy);
      [this.ty, this.tvy] = smoothDamp(this.ty, dest, this.tvy, this.tDampY, dt);
      this.ty = Math.max(sceneMinY, this.ty);
      // CameraController.LateUpdate.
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
