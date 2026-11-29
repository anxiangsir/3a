// Hornet's Air Sprint L/R state machine (Silksong port), extracted from the game loop.
// The host owns Hornet, input, audio and the game-specific jumps/attacks/clips.
export class AirSprintFSM2D {
  constructor(host, {
    speed = 12 * 48,
    accelStep = 1.1 * 48,
    duration = 0.235,
    clipTime = 4 / 17,
    fallClampFrom = 10 * 48,
    fallClampTo = 30 * 48,
    fallClampTime = 1.0,
    attackCooldown = 0.1,
    gravity = 2100,
    maxFallSpeed = 1500,
    shortRay = 3 * 48,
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
      phase: 'start', time: 0, wait: 0, clip: '', clipTime: 0, vx: h.vx,
      target: target ?? h.facing * this.speed,
      attackCooldown, sprintTimer, sound, forceShort,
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
    s.phase = 'start';
    s.time = 0;
    s.attackCooldown = Math.max(this.attackCooldownTime, s.attackCooldown);
    const clip = s.forceShort || this.host.terrainBelow(this.shortRay) ? 'sprint_air_short' : 'sprint_air';
    if (clip !== s.clip || (clip === 'sprint_air' && s.clipTime >= this.clipTime)) {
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
    s.phase = 'loop';
    s.time = 0;
    if (s.clip !== 'sprint_air_loop') {
      s.clip = 'sprint_air_loop';
      s.clipTime = 0;
      this.host.onClip(s.clip);
    }
    s.vx = this._accelerate(h.vx, s.target, this.accelStep);
    h.vx = s.vx;
    if (!this.host.input.held('KeyC')) this.end();
  }

  update(dt) {
    const s = this.state;
    if (!s) return;
    const h = this.host.hornet;
    if (s.phase === 'restart' || s.phase === 'toLoop') {
      h.vy = Math.min(h.vy + this.gravity * dt, this.maxFallSpeed);
      if (s.wait-- > 0) return;
      if (s.phase === 'restart') this._enterStart();
      else this._enterLoop();
      return;
    }
    s.time += dt;
    s.clipTime += dt;
    s.vx = this._accelerate(s.vx, s.target, this.accelStep * 50 * dt);
    h.vx = s.vx;
    const fallClamp = s.phase === 'start'
      ? this.fallClampFrom + (this.fallClampTo - this.fallClampFrom) * Math.min(1, s.time / this.fallClampTime)
      : this.maxFallSpeed;
    h.vy = Math.min(h.vy + this.gravity * dt, fallClamp);
    if (s.phase === 'start' &&
        (s.time >= this.duration || (s.clip === 'sprint_air' && s.clipTime >= this.clipTime))) {
      this._enterLoop();
      return;
    }
    if (s.phase === 'loop' && !this.host.input.held('KeyC')) {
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
    if (!s) return;
    this.state = null;
    this.host.hornet.airSprint = null;
    if (s.sound) s.sound.pause();
    this.host.onEnd(extraVx);
  }

  cancel() {
    this.state = null;
    this.host.hornet.airSprint = null;
  }

  dashPressed() {
    const s = this.state;
    if (!s || s.phase !== 'start') return;
    if (this.host.hornet.dashCooldown <= 0) {
      this.end();
      this.host.heroDash();
    } else {
      s.phase = 'restart';
      s.wait = 1;
    }
  }

  jumpPressed() {
    const s = this.state;
    if (!s || (s.phase !== 'start' && s.phase !== 'loop')) return;
    if (this.host.approachingSolidGround()) {
      this.host.queueJump();
      if (s.phase === 'start') {
        s.phase = 'toLoop';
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
    if (!s || (s.phase !== 'start' && s.phase !== 'loop')) return;
    const h = this.host.hornet;
    if (h.onGround) {
      if (this.host.input.held('KeyC')) {
        if (s.sound) s.sound.pause();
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
    if (wall === 0) return;
    if (s.phase === 'loop') {
      this.end();
    } else if (wall === h.facing) {
      this.end();
      h.dashAvailable = true;
      h.dashCooldown = 0;
      h.jumpsLeft = 1;
    }
  }
}
