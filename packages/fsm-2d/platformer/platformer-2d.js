// Metroidvania / side-scrolling 2D action-platformer character controller.
// Extracted from Hollow Knight: Silksong (Hornet movement physics: variable jump, coyote time,
// jump buffer, double jump, wall-slide/wall-kick, ground/air dash, pogo bounce, i-frames & hazard respawn).

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Deterministic 2D side-scrolling hero controller using pixel coordinates (+x right, +y down).
 */
export class Platformer2DController {
  constructor(opts = {}) {
    this.x = opts.x ?? 0;
    this.y = opts.y ?? 0; // feet Y
    this.vx = 0;
    this.vy = 0;
    this.facing = opts.facing ?? 1; // 1 right, -1 left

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
    this.coyoteDuration = opts.coyoteDuration ?? 0.10;
    this.jumpBufferDuration = opts.jumpBufferDuration ?? 0.12;
    this.maxAirJumps = opts.maxAirJumps ?? 1;

    this.dashSpeed = opts.dashSpeed ?? 1020;
    this.dashDuration = opts.dashDuration ?? 0.20;
    this.dashCooldown = opts.dashCooldown ?? 0.40;
    this.pogoBounceSpeed = opts.pogoBounceSpeed ?? 780;
    this.iFrameDuration = opts.iFrameDuration ?? 1.1;

    this.onGround = false;
    this.onWall = 0; // -1 left wall, 1 right wall, 0 none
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
    if (invuln) this.invulnTimer = this.iFrameDuration;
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
    if (this.dashTimer > 0 || this.dashCdTimer > 0) return false;
    if (!this.onGround && !this.airDashAvailable) return false;
    this.dashDir = dir >= 0 ? 1 : -1;
    this.facing = this.dashDir;
    this.dashTimer = this.dashDuration;
    this.dashCdTimer = this.dashCooldown;
    this.vy = 0;
    this.vx = this.dashDir * this.dashSpeed;
    if (!this.onGround) this.airDashAvailable = false;
    this.events?.emit("platformer:dash", { dir: this.dashDir, airborne: !this.onGround });
    return true;
  }

  /** Down-slash pogo bounce (resets air dash & double jump just like Hollow Knight / Silksong). */
  triggerPogo(bounceSpeed = this.pogoBounceSpeed) {
    this.vy = -Math.abs(bounceSpeed);
    this.onGround = false;
    this.dashTimer = 0;
    this.airDashAvailable = true;
    this.airJumpsLeft = this.maxAirJumps;
    this.events?.emit("platformer:pogo", { x: this.x, y: this.y });
  }

  /** Applies attack recoil or damage knockback with optional i-frames. */
  applyRecoil(dir, speed = 340, duration = 0.12) {
    this.recoilVx = (dir >= 0 ? 1 : -1) * speed;
    this.recoilTimer = duration;
  }

  takeHit(fromX, { knockbackX = 420, knockbackY = -360, duration = 0.18, invuln = this.iFrameDuration } = {}) {
    if (this.invulnTimer > 0) return false;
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

  /**
   * Advances 2D kinematics by `dt` seconds against a pluggable arena bounds/collision adapter.
   * @param {number} dt
   * @param {{ moveX?: number, jumpPressed?: boolean, jumpHeld?: boolean, jumpReleased?: boolean, dashPressed?: boolean, sprintHeld?: boolean }} input
   * @param {{ floorY?: number, solidAt?: (x: number) => boolean, wallLeft?: number, wallRight?: number, ceilingY?: number }} arena
   */
  step(dt, input = {}, arena = {}) {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const moveX = input.moveX ?? 0;
    const wallLeft = arena.wallLeft ?? -Infinity;
    const wallRight = arena.wallRight ?? Infinity;
    const ceilingY = arena.ceilingY ?? -Infinity;
    const floorY = arena.floorY ?? 0;
    const solidAt = arena.solidAt || (() => true);

    if (this.coyoteTimer > 0) this.coyoteTimer = Math.max(0, this.coyoteTimer - safeDt);
    if (this.jumpBufferTimer > 0) this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - safeDt);
    if (this.dashCdTimer > 0) this.dashCdTimer = Math.max(0, this.dashCdTimer - safeDt);
    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - safeDt);
    if (this.recoilTimer > 0) this.recoilTimer = Math.max(0, this.recoilTimer - safeDt);

    if (input.jumpPressed) this.queueJump();
    if (input.jumpReleased) this.releaseJump();
    if (input.dashPressed) this.triggerDash(moveX !== 0 ? moveX : this.facing);

    // 1. Dash state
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
      // Horizontal acceleration & sprint handling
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

      // Consume buffered jump (ground/coyote -> wall-kick -> double-jump)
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

      // Gravity & wall slide clamp
      this.vy = Math.min(this.maxFallSpeed, this.vy + this.gravity * safeDt);
      if (!this.onGround && this.onWall !== 0 && moveX * this.onWall > 0 && this.vy > this.wallSlideSpeed) {
        this.vy = this.wallSlideSpeed;
      }
    }

    // 2. Integrate X & resolve walls
    this.x += this.vx * safeDt;
    this.onWall = 0;
    if (this.x - this.halfW < wallLeft) {
      this.x = wallLeft + this.halfW;
      if (this.vx < 0) this.vx = 0;
      this.onWall = -1;
    } else if (this.x + this.halfW > wallRight) {
      this.x = wallRight - this.halfW;
      if (this.vx > 0) this.vx = 0;
      this.onWall = 1;
    }

    // 3. Integrate Y & resolve floor / ceiling
    const prevY = this.y;
    this.y += this.vy * safeDt;
    if (this.y - this.height < ceilingY) {
      this.y = ceilingY + this.height;
      if (this.vy < 0) this.vy = 0;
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

  /**
   * Integrates the current x/y/vx/vy and resolves arena walls, ceiling and floor without
   * applying input or gravity. The game keeps its own velocity state and applies landing effects
   * from `landed`/`hitWall`/`hitCeiling`. `ceilingAt(x)` returns the minimum y; `stepCeiling`
   * blocks sideways movement into a lower ceiling step.
   */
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
    height = this.height,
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
      if (this.vx < 0) this.vx = 0;
      hitWall = -1;
    } else if (this.x + halfW > wallRight) {
      this.x = wallRight - halfW;
      if (this.vx > 0) this.vx = 0;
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
          if (this.vy < 0) this.vy = 0;
          hitCeiling = true;
        }
      } else if (this.y < ceiling) {
        this.y = ceiling;
        if (this.vy < 0) this.vy = 0;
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
      if (landed) this.events?.emit("platformer:land", { x: this.x, y: this.y });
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
      hitCeiling,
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
      bottom: this.y,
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
      invulnerable: this.invulnTimer > 0,
    };
  }
}
