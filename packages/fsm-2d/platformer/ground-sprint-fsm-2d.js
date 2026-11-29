// Hornet's Ground Sprint state machine (Silksong port), extracted from the game loop.
// Owns the run / turn / skid / jump-antic / bonk phases and their velocities. The sprint-attack
// sub-FSM stays game-specific and is reached through host.startSprintAttack / updateSprintAttack.
export class GroundSprintFSM2D {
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
    maxFallSpeed = 1500,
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
      phase: 'run', time: 0, clip: '', clipTime: 0, target: 0, sprintTimer,
      attackCooldown, didSkid: false, altTimer: 0, attack: null, isSprinting: true,
    };
    this.state = s;
    h.groundSprint = s;
    this.enterRun();
    return s;
  }

  setClip(clip, restart = false) {
    const s = this.state;
    if (!s || (clip === s.clip && !restart)) return;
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
    s.phase = 'run';
    s.time = 0;
    s.attack = null;
    h.x += h.facing * this.nudge;
    s.target = h.facing * this.speed;
    this.setClip('rush');
    this.accelerate(this.accelStep);
    this.runListen(0);
  }

  runListen(dt) {
    const s = this.state;
    const h = this.host.hornet;
    const input = this.host.input;
    if (!input.held('KeyC')) {
      this.skid();
      return;
    }
    s.attackCooldown = Math.max(0, s.attackCooldown - dt);
    if (s.attackCooldown === 0 && this.host.consumeAttack()) {
      this.host.startSprintAttack(s);
      return;
    }
    if (this.host.consumeJump()) {
      s.phase = 'jumpAntic';
      s.time = 0;
      s.altTimer = 0;
      this.host.audio.playVoiceTable('grunt');
      this.setClip('shuttlecock_antic', true);
      return;
    }
    const left = input.held('ArrowLeft') && !this.host.blocked();
    const right = input.held('ArrowRight') && !this.host.blocked();
    if ((h.facing > 0 && left && !right) || (h.facing < 0 && right && !left)) {
      s.altTimer = 0;
      this.turn();
    }
  }

  accelerate(step) {
    const h = this.host.hornet;
    const s = this.state;
    h.vx = Math.max(-this.maxSpeed, Math.min(this.maxSpeed,
      h.vx > s.target ? Math.max(s.target, h.vx - step) : Math.min(s.target, h.vx + step)));
  }

  decelerate(factor, dt) {
    const h = this.host.hornet;
    h.vx *= Math.pow(factor, 50 * dt);
    if (Math.abs(h.vx) < 0.001 * 48) h.vx = 0;
  }

  skidFactor() {
    const h = this.host.hornet;
    const forward = h.facing > 0 ? this.host.input.held('ArrowRight') : this.host.input.held('ArrowLeft');
    return forward ? this.skidDecelMoving : this.skidDecel;
  }

  skid() {
    const s = this.state;
    this.host.audio.playSprintSlide(0.95 + Math.random() * 0.1);
    s.isSprinting = false;
    if (s.sprintTimer <= this.grace) {
      this.host.end('toIdle');
      return;
    }
    s.phase = 'skid1';
    s.time = 0;
    s.didSkid = true;
    this.setClip('skid_end_1', true);
    this.host.hornet.vx *= this.skidFactor();
  }

  turn() {
    const s = this.state;
    const h = this.host.hornet;
    s.phase = 'turn';
    s.time = 0;
    this.host.audio.playSprintSlide(1.25 + Math.random() * 0.15);
    this.setClip('sprint_turn', true);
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
    s.phase = 'bonk';
    s.time = 0;
    s.attack = null;
    this.setClip('sprint_bonk', true);
    this.host.hornet.vx = -2 * this.host.hornet.facing * this.speed * this.bonkDecel;
  }

  update(dt) {
    const s = this.state;
    if (!s) return;
    const h = this.host.hornet;
    s.time += dt;
    s.clipTime += dt;
    if (!(s.attack && s.attack.noGravity)) {
      h.vy = Math.min(h.vy + this.gravity * dt, this.maxFallSpeed);
    }
    if (s.phase === 'run') {
      s.sprintTimer += dt;
      s.altTimer -= dt;
      this.accelerate(this.accelStep * 50 * dt);
      this.runListen(dt);
      return;
    }
    if (s.phase === 'turn') {
      this.decelerate(this.turnDecel, dt);
      s.attackCooldown = Math.max(0, s.attackCooldown - dt);
      if (s.attackCooldown === 0 && this.host.consumeAttack()) {
        this.host.startSprintAttack(s);
        return;
      }
      if (this.clipDone()) this.turnEnd();
      return;
    }
    if (s.phase === 'skid1' || s.phase === 'skid2') {
      this.decelerate(this.skidFactor(), dt);
      if (this.host.consumeJump()) {
        this.host.end('normal');
        this.host.heroJumpPressed();
        return;
      }
      if (this.clipDone()) {
        if (s.phase === 'skid1') {
          s.phase = 'skid2';
          s.time = 0;
          this.setClip('skid_end_2', true);
          h.vx *= this.skidFactor();
        } else {
          this.host.end('normal');
        }
      }
      return;
    }
    if (s.phase === 'jumpAntic') {
      if (this.clipDone()) {
        this.host.end('normal');
        this.host.startShuttlecockJump();
      }
      return;
    }
    if (s.phase === 'bonk') {
      this.decelerate(this.bonkDecel, dt);
      if (this.clipDone()) this.host.end('toIdle');
      return;
    }
    if (s.phase === 'attack') this.host.updateSprintAttack(s, dt);
  }

  contacts() {
    const s = this.state;
    if (!s) return;
    const h = this.host.hornet;
    if (s.phase === 'run') {
      if (!h.onGround) {
        this.host.startAirSprintFromGround(s);
        return;
      }
      if (this.host.wallAtFacing()) {
        if (s.sprintTimer > this.bonkTime) this.bonk(false);
        else {
          h.vx = 0;
          this.host.end('toIdle');
        }
      }
      return;
    }
    if (s.phase === 'turn' && !h.onGround) {
      this.turnEnd();
      return;
    }
    if ((s.phase === 'skid1' || s.phase === 'skid2') && !h.onGround) {
      this.host.end('normal');
      return;
    }
    if (s.phase === 'attack') this.host.sprintAttackContacts(s);
  }

  end(kind, extraVx = 0) {
    if (!this.state) return;
    this.state = null;
    this.host.end(kind, extraVx);
  }

  cancel() {
    if (!this.state) return;
    const s = this.state;
    this.state = null;
    this.host.cancel(s);
  }

  jumpPressed() {
    const s = this.state;
    if (!s) return;
    if (s.phase === 'turn') this.host.backflip(s);
    else if (this.host.wandererRecoilListening(s)) s.attack.data.jumpPressed = true;
    else this.host.queueJump();
  }

  attackPressed() {
    const s = this.state;
    if (!s) return;
    if (s.phase === 'skid1' || s.phase === 'skid2') {
      if (s.phase === 'skid1' && (this.host.input.held('ArrowLeft') || this.host.input.held('ArrowRight'))) {
        this.host.startSprintAttack(s);
        return;
      }
      this.host.end('normal', this.host.hornet.vx);
      this.host.hornet.attackCooldown = 0;
      this.host.performAttack();
      return;
    }
    if (this.host.wandererRecoilListening(s)) s.attack.data.attackPressed = true;
    else this.host.queueAttack();
  }

  toolPressed() {
    const s = this.state;
    if (!s || (s.phase !== 'skid1' && s.phase !== 'skid2')) return false;
    this.host.end('normal', this.host.hornet.vx);
    return true;
  }
}
