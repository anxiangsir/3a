// Ground / air / down dash state machine for 2D action-platformers.
// Owns dash timing and velocity; the game keeps eligibility (dashAvailable / cooldown) and
// the post-dash transitions (air sprint, ground sprint, landing).
export class DashFSM2D {
  constructor({
    groundDuration = 0.10,
    airDuration = 0.02,
    downDuration = 0.25,
    groundSpeed = 1020,
    airSpeed = 1020,
    downSpeed = 1500,
    events = null,
  } = {}) {
    this.groundDuration = groundDuration;
    this.airDuration = airDuration;
    this.downDuration = downDuration;
    this.groundSpeed = groundSpeed;
    this.airSpeed = airSpeed;
    this.downSpeed = downSpeed;
    this.events = events;

    this.kind = "none"; // "ground" | "air" | "down" | "none"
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

  /** Starts a dash. `kind` is "ground" | "air" | "down"; speed/timing can be overridden per call. */
  trigger(kind = "ground", dir = 1, { duration = null, speed = null, downSpeed = null } = {}) {
    this.kind = kind;
    this.dir = dir >= 0 ? 1 : -1;
    this.timer = duration ?? (kind === "down" ? this.downDuration : kind === "air" ? this.airDuration : this.groundDuration);
    this.duration = this.timer;
    this.finished = false;
    this.vx = kind === "down" ? 0 : this.dir * (speed ?? (kind === "air" ? this.airSpeed : this.groundSpeed));
    this.vy = kind === "down" ? (downSpeed ?? this.downSpeed) : 0;
    this.events?.emit("dash:start", { kind: this.kind, dir: this.dir, duration: this.timer, vx: this.vx, vy: this.vy });
    return this;
  }

  /**
   * Advances the dash. Returns the state plus `step` (the part of dt spent dashing) so the
   * caller can finish the frame with the post-dash state.
   */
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
      step,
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
