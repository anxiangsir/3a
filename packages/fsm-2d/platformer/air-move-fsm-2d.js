// Hornet's jump / double-jump / jump-cut / glide / Shuttlecock movement helpers.
// Operates on the host Hornet so the game can keep its existing animation/render mirrors.
export class AirMoveFSM2D {
  constructor({
    jumpRiseTime = 8 / 50,
    doubleJumpWindup = 4 / 50,
    doubleJumpRise = 4 / 50,
    doubleJumpSpeed = 18.6 * 48 * 1.1,
    glideGravityScale = 0.1,
    glideRestore = 5,
    shuttlecockDecay = 5,
  } = {}) {
    this.jumpRiseTime = jumpRiseTime;
    this.doubleJumpWindup = doubleJumpWindup;
    this.doubleJumpRise = doubleJumpRise;
    this.doubleJumpSpeed = doubleJumpSpeed;
    this.glideGravityScale = glideGravityScale;
    this.glideRestore = glideRestore;
    this.shuttlecockDecay = shuttlecockDecay;
  }

  /** Ground jump state (the game sets vy/onGround/anim/audio). */
  groundJump(h, speed) {
    h.jumpingFromInput = true;
    h.jumpVelocity = speed;
    h.jumpRiseTimer = this.jumpRiseTime;
    h.jumpHoldTimer = 0;
    h.glidePrimed = false;
  }

  /** Shared jump state for wall jumps, Shuttlecock jumps and backflips. */
  startJump(h, speed, minHold = h.jumpMinHoldTime) {
    h.jumpingFromInput = true;
    h.jumpVelocity = speed;
    h.jumpRiseTimer = this.jumpRiseTime;
    h.jumpHoldTimer = 0;
    h.jumpMinHoldTime = minHold;
    h.glidePrimed = false;
  }

  /** Double-jump windup (the game applies the initial vy clamp and animation/audio). */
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

  /** Glide state + gravity scale; returns whether the brolly just opened this frame. */
  updateGlide(h, dt, { holdingJump = false, onWall = h.onWall } = {}) {
    if (!holdingJump) h.glidePrimed = false;
    const opened = !!h.glidePrimed && holdingJump && h.vy > 0 && !h.onGround && onWall === 0;
    const wasGliding = h.gliding;
    h.gliding = opened;
    h.gravityScale = opened ? this.glideGravityScale
      : Math.min(1, h.gravityScale + this.glideRestore * dt);
    return { gliding: opened, opened: opened && !wasGliding, gravityScale: h.gravityScale };
  }

  /** Double-jump windup/rise timers; assigns the rise velocity. */
  updateDoubleJump(h, dt) {
    if (h.doubleJumpWindupTimer > 0) {
      h.doubleJumpWindupTimer = Math.max(0, h.doubleJumpWindupTimer - dt);
      if (h.doubleJumpWindupTimer === 0) h.doubleJumpRiseTimer = this.doubleJumpRise;
    }
    if (h.doubleJumpRiseTimer > 0) {
      h.vy = -this.doubleJumpSpeed;
      h.doubleJumpRiseTimer = Math.max(0, h.doubleJumpRiseTimer - dt);
    }
  }

  /** Variable jump height: hold continues the rise, an early release halves the upward velocity. */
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
    if (h.vy >= 0) h.jumpingFromInput = false;
  }

  startShuttlecock(h, speed, sound = null) {
    h.shuttlecock = { speed, sound };
    return h.shuttlecock;
  }

  /** Ends the Shuttlecock; in the air its speed carries on as extra air velocity when `carry`. */
  endShuttlecock(h, carry = true) {
    const c = h.shuttlecock;
    if (!c) return null;
    h.shuttlecock = null;
    if (c.sound) c.sound.pause();
    if (carry && !h.onGround) {
      h.extraAirVx = c.speed;
      h.extraAirDecay = this.shuttlecockDecay;
    }
    return c;
  }

  /**
   * HeroController while cState.shuttleCock: holds vx at the shuttlecock speed, cancels on an
   * attack or a fall after the jump, and reports the air-sprint/ground-sprint hand-offs.
   */
  updateShuttlecock(h, { attackAnimTimer = h.attackAnimTimer, dashHeld = false } = {}) {
    const c = h.shuttlecock;
    if (!c) return { active: false, ended: false, airSprint: false, speed: 0 };
    if (attackAnimTimer > 0 || (h.vy >= 0 && !h.jumpingFromInput && !h.onGround)) {
      const speed = c.speed;
      this.endShuttlecock(h, true);
      return { active: false, ended: true, airSprint: attackAnimTimer <= 0 && dashHeld, speed };
    }
    h.vx = c.speed;
    return { active: true, ended: false, airSprint: false, speed: c.speed };
  }

  /** Landing hand-off: dash held -> ground sprint. */
  shuttlecockLanded(h, dashHeld = false) {
    this.endShuttlecock(h, false);
    return !!dashHeld;
  }
}
