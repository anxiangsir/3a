// Hornet's wall contact / wall-stick / wall-slide / wall-jump state machine.
// The host owns the arena walls and Hornet; this module owns the wall flags and timers.
export class WallSlideFSM2D {
  constructor({
    stickTime = 0.15,
    slideGravity = 24 * 48,
    maxFallSpeed = 1500,
    wallJumpSpeed = 25 * 48,
    lockTime = 15 / 50,
    walkSpeed = 12 * 48,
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

  /** dir: -1 left wall, 1 right wall, 0 none. A fresh contact starts the wall-stick window. */
  contact(dir) {
    if (!dir) {
      this.onWall = 0;
      this.stickTimer = 0;
      return;
    }
    if (this.onWall === 0) this.stickTimer = this.stickTime;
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

  /**
   * Advances the wall timers and returns the resulting vertical velocity.
   * While sticking, vy is held at 0; after the stick window a wall slide accelerates down.
   */
  update(dt, { vy = 0, onGround = true } = {}) {
    if (this.jumpTimer > 0) this.jumpTimer = Math.max(0, this.jumpTimer - dt);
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

  /** Starts a wall jump; returns false when she is not on a wall. */
  jump() {
    if (this.onWall === 0) return false;
    this.jumpDir = -this.onWall;
    this.jumpTimer = this.lockTime;
    this.jumpTargetSpeed = this.walkSpeed;
    this.stickTimer = 0;
    return true;
  }

  cancelJump() {
    this.jumpTimer = 0;
  }

  /** The wall-jump horizontal velocity for the current lock timer (eases to walk speed). */
  jumpVx() {
    if (this.jumpTimer <= 0) return 0;
    const ratio = this.jumpTimer / this.lockTime;
    return this.jumpDir * (this.jumpTargetSpeed + (this.wallJumpSpeed - this.jumpTargetSpeed) * ratio);
  }
}
