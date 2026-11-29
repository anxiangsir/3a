// Hornet's Charge Slash timeline (Silksong port): elapsed/source windows, Witch chain
// restart/commit, leap/effect triggers, per-window hit ticks and end. The game applies
// animation/audio/hit calls from the returned events.
export class ChargeSlashFSM2D {
  constructor() {
    this.crestId = "hunter";
    this.elapsed = -1;
    this.effectStart = 0;
    this.commitAt = -1;
    this.nextLoopAt = -1;
    this.endAt = 0;
    this.chainCount = 0;
    this.queued = false;
    this.braked = false;
    this.hitSets = [];
    this.hitTicks = [];
  }

  get active() {
    return this.elapsed >= 0;
  }

  start(crestId, source) {
    this.crestId = crestId;
    this.elapsed = 0;
    this.effectStart = source.effectTrigger;
    this.commitAt = crestId === "witch" ? (source.actorFrameCount - 1) / source.actorFps : -1;
    this.nextLoopAt = -1;
    this.endAt = source.totalDuration ||
      Math.max(
        source.actorFrameCount / source.actorFps,
        source.effectTrigger + (source.effectDuration ?? source.effectFrameCount / source.effectFps),
      );
    this.chainCount = 1;
    this.queued = false;
    this.braked = false;
    this.hitSets = source.windows.map(() => new Set());
    this.hitTicks = source.windows.map(() => -1);
    return this;
  }

  reset() {
    this.elapsed = -1;
    this.queued = false;
    this.braked = false;
    this.chainCount = 0;
    this.commitAt = -1;
    this.nextLoopAt = -1;
    this.endAt = 0;
    this.hitSets = [];
    this.hitTicks = [];
  }

  queue() {
    this.queued = true;
  }

  markBraked() {
    this.braked = true;
  }

  /** Mirrors the module state onto the game's Hornet fields (animation/render/input read them). */
  sync(hornet) {
    hornet.chargeSlashElapsed = this.elapsed;
    hornet.chargeSlashCrestId = this.crestId;
    hornet.chargeSlashHitSets = this.hitSets;
    hornet.chargeSlashHitTicks = this.hitTicks;
    hornet.chargeSlashBraked = this.braked;
    hornet.chargeSlashEffectStart = this.effectStart;
    hornet.chargeSlashCommitAt = this.commitAt;
    hornet.chargeSlashNextLoopAt = this.nextLoopAt;
    hornet.chargeSlashEndAt = this.endAt;
    hornet.chargeSlashChainCount = this.chainCount;
    hornet.chargeSlashQueued = this.queued;
  }

  /**
   * Advances the timeline. Returns the events the game applies:
   * `{ active, previousElapsed, elapsed, leap, effect, witchLoop, witchChain, windows, braked, ended }`.
   * `windows` hold `{ index, window, effectTime, hitSet }` for active damager windows.
   */
  update(dt, source) {
    if (this.elapsed < 0) return { active: false, elapsed: -1 };
    const previousElapsed = this.elapsed;
    this.elapsed += dt;
    let witchLoop = false;
    let witchChain = false;

    if (this.crestId === "witch") {
      if (this.nextLoopAt >= 0 && this.elapsed >= this.nextLoopAt) {
        this.effectStart = this.nextLoopAt;
        this.nextLoopAt = -1;
        this.chainCount++;
        this.hitSets = source.windows.map(() => new Set());
        this.hitTicks = source.windows.map(() => -1);
        witchLoop = true;
      }
      if (this.commitAt >= 0 && this.elapsed >= this.commitAt) {
        const commitAt = this.commitAt;
        this.commitAt = -1;
        if (this.queued && this.chainCount < (source.maxChain ?? Infinity)) {
          this.queued = false;
          witchChain = true;
          this.nextLoopAt = commitAt + source.loopEventFrame / source.loopFps;
          this.commitAt = commitAt + source.loopFrameCount / source.loopFps;
          this.endAt = Math.max(this.endAt, this.nextLoopAt + source.effectDuration);
        } else {
          this.queued = false;
        }
      }
    }

    const leap = !!source.leapTrigger && previousElapsed < source.leapTrigger && this.elapsed >= source.leapTrigger;
    const effect = previousElapsed < source.effectTrigger && this.elapsed >= source.effectTrigger;
    const effectTime = this.elapsed - this.effectStart;
    const windows = [];
    if (effectTime >= 0) {
      for (let i = 0; i < source.windows.length; i++) {
        const window = source.windows[i];
        if (effectTime < window.open || effectTime >= window.close) continue;
        if (window.hitInterval) {
          const tick = Math.floor((effectTime - window.open) / window.hitInterval);
          if (tick !== this.hitTicks[i]) {
            this.hitTicks[i] = tick;
            this.hitSets[i].clear();
          }
        }
        windows.push({ index: i, window, effectTime, hitSet: this.hitSets[i] });
      }
    }

    const ended = this.elapsed >= this.endAt;
    if (ended) this.elapsed = -1;
    return {
      active: true,
      previousElapsed,
      elapsed: this.elapsed,
      leap,
      effect,
      witchLoop,
      witchChain,
      windows,
      braked: this.braked,
      ended,
    };
  }
}
