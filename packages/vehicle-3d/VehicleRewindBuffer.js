// Horizon-style Rewind (Time Reversal) Ring Buffer for 3a/vehicle:
// - Zero per-frame heap allocations: flat Float32Array circular buffer storing up to `maxFrames` (default 300 = 5s @ 60Hz)
//   of full multi-vehicle rigid-body states + RaceDirector checkpoint/lap/skill telemetry!
// - Smooth sub-frame linear/angular interpolation during reverse playback (default 2.0x rewind speed)
// - Optional world prop smash restoration hooks so crashed fences, cacti & stakes stand back up as time rewinds!

function lerpAngle(a, b, t) {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

// Per-vehicle float stride (20 floats = 80 bytes/frame/car -> 4 cars * 300 frames = ~96 KB, single car = 24 KB)
const VEH_STRIDE = 20;
// Global race header stride (10 floats)
const HDR_STRIDE = 10;

export class VehicleRewindBuffer {
  constructor({ maxSeconds = 5.0, hz = 60, maxVehicles = 8, rewindSpeed = 1.85 } = {}) {
    this.maxSeconds = maxSeconds;
    this.hz = hz;
    this.sampleInterval = 1 / hz;
    this.capacity = Math.max(30, Math.round(maxSeconds * hz));
    this.maxVehicles = maxVehicles;
    this.rewindSpeed = rewindSpeed;

    this.frameStride = HDR_STRIDE + this.maxVehicles * VEH_STRIDE;
    this.data = new Float32Array(this.capacity * this.frameStride);

    // Per-racer integer checkpoint/lap state packed cleanly into Int32Array (zero GC!)
    this.racerIntStride = 6; // lap, nextCp, passedCps, lastValidCp, finished, wrongWay
    this.racerInts = new Int32Array(this.capacity * this.maxVehicles * this.racerIntStride);

    this.head = 0;        // Next write slot [0 .. capacity-1]
    this.count = 0;       // Valid frames stored [0 .. capacity]
    this.accum = 0;       // Time accumulator since last recorded sample
    this.rewinding = false;
    this.cursor = 0;      // Floating-point reverse offset from newest frame [0 .. count-1]
    this.rewindVisualBlend = 0; // Smooth 0..1 filter blend for post-processing & HUD

    // Optional external smashable prop log: ring of { raceTime, restoreFn / id }
    this._smashEvents = [];
  }

  clear() {
    this.head = 0;
    this.count = 0;
    this.accum = 0;
    this.rewinding = false;
    this.cursor = 0;
    this.rewindVisualBlend = 0;
    this._smashEvents.length = 0;
  }

  /** Number of seconds currently available to rewind. */
  get availableSeconds() {
    if (this.count <= 1) return 0;
    const remainFrames = Math.max(0, (this.count - 1) - (this.rewinding ? this.cursor : 0));
    return remainFrames * this.sampleInterval;
  }

  /** Normalized [0..1] rewind bar fill. */
  get availableFraction() {
    return Math.max(0, Math.min(1, this.availableSeconds / this.maxSeconds));
  }

  /** Registers a destructible prop smash at `raceTime` so rewinding past `raceTime` stands the prop back up! */
  recordPropSmash(raceTime, restoreCallback) {
    if (typeof restoreCallback !== "function") return;
    this._smashEvents.push({ raceTime, restoreCallback });
    if (this._smashEvents.length > 256) {
      this._smashEvents.shift();
    }
  }

  _slotIndex(offsetFromNewest) {
    // offsetFromNewest = 0 -> newest recorded slot (head - 1)
    const idx = (this.head - 1 - offsetFromNewest + this.capacity * 4) % this.capacity;
    return idx;
  }

  /** Captures a snapshot of all vehicles + RaceDirector state when driving forward. */
  record(dt, vehicles, director = null) {
    if (this.rewinding || !vehicles || vehicles.length === 0) return;
    this.rewindVisualBlend = Math.max(0, this.rewindVisualBlend - dt * 6.0);

    this.accum += dt;
    if (this.count > 0 && this.accum < this.sampleInterval) return;
    this.accum = 0;

    const slot = this.head;
    const base = slot * this.frameStride;
    const d = this.data;

    const raceTime = director ? director.raceTime : 0;
    d[base + 0] = raceTime;
    d[base + 1] = director ? director.skillScore : 0;
    d[base + 2] = director ? director.chainPoints : 0;
    d[base + 3] = director ? director.chainMultiplier : 1;
    d[base + 4] = director ? director.chainSkills : 0;
    d[base + 5] = director ? director.chainTimer : 0;
    d[base + 6] = vehicles.length;
    d[base + 7] = director && director.state === "finished" ? 2 : (director && director.state === "racing" ? 1 : 0);

    const nVeh = Math.min(this.maxVehicles, vehicles.length);
    for (let i = 0; i < nVeh; i++) {
      const v = vehicles[i];
      const o = base + HDR_STRIDE + i * VEH_STRIDE;
      d[o + 0] = v.position.x;
      d[o + 1] = v.position.y;
      d[o + 2] = v.position.z;
      d[o + 3] = v.velocity.x;
      d[o + 4] = v.velocity.y;
      d[o + 5] = v.velocity.z;
      d[o + 6] = v.yaw;
      d[o + 7] = v.pitch;
      d[o + 8] = v.roll;
      d[o + 9] = v.yawRate;
      d[o + 10] = v.steerAngle;
      d[o + 11] = v.rpm;
      d[o + 12] = v.gear;
      d[o + 13] = v.dirtiness ?? 0.08;
      d[o + 14] = v.wheels[0]?.spin ?? 0;
      d[o + 15] = v.wheels[0]?.compression ?? 0;
      d[o + 16] = v.wheels[1]?.compression ?? 0;
      d[o + 17] = v.wheels[2]?.compression ?? 0;
      d[o + 18] = v.wheels[3]?.compression ?? 0;
      d[o + 19] = v.bodyDamage ?? 0;

      const r = director?.racers?.[i];
      const ri = (slot * this.maxVehicles + i) * this.racerIntStride;
      if (r) {
        this.racerInts[ri + 0] = r.lap;
        this.racerInts[ri + 1] = r.nextCp;
        this.racerInts[ri + 2] = r.passedCps;
        this.racerInts[ri + 3] = r.lastValidCp;
        this.racerInts[ri + 4] = r.finished ? 1 : 0;
        this.racerInts[ri + 5] = Math.round((r.lapStart || 0) * 1000);
      }
    }

    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;

    // Prune smash events older than our oldest buffered raceTime
    if (this._smashEvents.length > 0 && this.count > 2) {
      const oldestSlot = this._slotIndex(this.count - 1);
      const oldestTime = d[oldestSlot * this.frameStride];
      while (this._smashEvents.length > 0 && this._smashEvents[0].raceTime < oldestTime - 0.5) {
        this._smashEvents.shift();
      }
    }
  }

  /** Begins rewinding if at least ~0.25s of history exists. */
  startRewind() {
    if (this.rewinding) return true;
    if (this.count < 12) return false;
    this.rewinding = true;
    this.cursor = 0;
    return true;
  }

  /** Scrubs backward in time by `dt * rewindSpeed` and applies interpolated poses to all vehicles & director. */
  stepRewind(dt, vehicles, director = null) {
    if (!this.rewinding || this.count < 2) {
      this.rewinding = false;
      return false;
    }

    this.rewindVisualBlend = Math.min(1, this.rewindVisualBlend + dt * 9.0);
    const maxOffset = this.count - 1;
    this.cursor = Math.min(maxOffset, this.cursor + (dt * this.rewindSpeed) / this.sampleInterval);

    const idxA = Math.min(maxOffset, Math.floor(this.cursor));
    const idxB = Math.min(maxOffset, idxA + 1);
    const alpha = this.cursor - idxA;

    const slotA = this._slotIndex(idxA);
    const slotB = this._slotIndex(idxB);
    const baseA = slotA * this.frameStride;
    const baseB = slotB * this.frameStride;
    const d = this.data;

    const rewoundRaceTime = d[baseA] + (d[baseB] - d[baseA]) * alpha;

    if (director) {
      director.raceTime = rewoundRaceTime;
      director.skillScore = Math.round(d[baseB + 1]);
      director.chainPoints = Math.round(d[baseB + 2]);
      director.chainMultiplier = Math.max(1, Math.round(d[baseB + 3]));
      director.chainSkills = Math.round(d[baseB + 4]);
      director.chainTimer = d[baseB + 5];
      if (director.state === "finished" && d[baseB + 7] === 1) {
        director.state = "racing";
      }
    }

    const nVeh = Math.min(this.maxVehicles, vehicles.length, d[baseA + 6] | 0);
    for (let i = 0; i < nVeh; i++) {
      const v = vehicles[i];
      const oA = baseA + HDR_STRIDE + i * VEH_STRIDE;
      const oB = baseB + HDR_STRIDE + i * VEH_STRIDE;

      v.position.set(
        d[oA + 0] + (d[oB + 0] - d[oA + 0]) * alpha,
        d[oA + 1] + (d[oB + 1] - d[oA + 1]) * alpha,
        d[oA + 2] + (d[oB + 2] - d[oA + 2]) * alpha,
      );
      v.velocity.set(
        d[oA + 3] + (d[oB + 3] - d[oA + 3]) * alpha,
        d[oA + 4] + (d[oB + 4] - d[oA + 4]) * alpha,
        d[oA + 5] + (d[oB + 5] - d[oA + 5]) * alpha,
      );
      v.prevVelocity.copy(v.velocity);
      v.yaw = lerpAngle(d[oA + 6], d[oB + 6], alpha);
      v.pitch = d[oA + 7] + (d[oB + 7] - d[oA + 7]) * alpha;
      v.roll = d[oA + 8] + (d[oB + 8] - d[oA + 8]) * alpha;
      v.yawRate = d[oA + 9] + (d[oB + 9] - d[oA + 9]) * alpha;
      v.steerAngle = d[oA + 10] + (d[oB + 10] - d[oA + 10]) * alpha;
      v.rpm = d[oA + 11] + (d[oB + 11] - d[oA + 11]) * alpha;
      v.gear = Math.max(1, Math.round(d[oB + 12]));
      v.dirtiness = d[oA + 13] + (d[oB + 13] - d[oA + 13]) * alpha;
      if (v.dirtUniform) v.dirtUniform.value = v.dirtiness;
      v.bodyDamage = d[oA + 19] + (d[oB + 19] - d[oA + 19]) * alpha;
      if (v.damageUniform) v.damageUniform.value = v.bodyDamage;

      const spin = d[oA + 14] + (d[oB + 14] - d[oA + 14]) * alpha;
      for (let wIdx = 0; wIdx < 4; wIdx++) {
        const w = v.wheels[wIdx];
        if (!w) continue;
        w.spin = spin;
        w.compression = d[oA + 15 + wIdx] + (d[oB + 15 + wIdx] - d[oA + 15 + wIdx]) * alpha;
        w.grounded = true;
      }

      const fsy = Math.sin(v.yaw);
      const fcy = Math.cos(v.yaw);
      v.speed = v.velocity.x * fsy + v.velocity.z * fcy;
      v.lateralSpeed = v.velocity.x * fcy - v.velocity.z * fsy;
      v.speedKmh = Math.abs(v.speed) * 3.6;
      v.braking = false;
      v.handbraking = false;
      v.shiftTimer = 0;
      if (v.terrain) {
        v.surface = v.terrain.sampleAt(v.position.x, v.position.z).surface;
      }
      v.syncVisuals();

      const r = director?.racers?.[i];
      if (r) {
        const ri = (slotB * this.maxVehicles + i) * this.racerIntStride;
        r.lap = Math.max(1, this.racerInts[ri + 0]);
        r.nextCp = this.racerInts[ri + 1];
        r.passedCps = this.racerInts[ri + 2];
        r.lastValidCp = this.racerInts[ri + 3];
        r.finished = this.racerInts[ri + 4] === 1;
        r.lapStart = this.racerInts[ri + 5] / 1000;
        const nextCp = director.checkpoints[r.nextCp];
        const distToNext = nextCp ? Math.hypot(v.position.x - nextCp.x, v.position.z - nextCp.z) : 0;
        r.totalProgress = r.passedCps * 1000 - distToNext;
        r.wrongWay = false;
        r.missedTimer = 0;
      }
    }

    director?._sortStandings?.();

    // Restore any destructible roadside props that were smashed AFTER `rewoundRaceTime`!
    for (let i = this._smashEvents.length - 1; i >= 0; i--) {
      if (this._smashEvents[i].raceTime >= rewoundRaceTime) {
        try {
          this._smashEvents[i].restoreCallback();
        } catch (_) {}
        this._smashEvents.splice(i, 1);
      }
    }

    return this.cursor < maxOffset;
  }

  /** Commits the rewound point in time, truncating the future tail cleanly so new driving continues from here. */
  stopRewind() {
    if (!this.rewinding) return;
    const dropFrames = Math.min(this.count - 1, Math.floor(this.cursor));
    if (dropFrames > 0) {
      this.head = (this.head - dropFrames + this.capacity * 4) % this.capacity;
      this.count = Math.max(1, this.count - dropFrames);
    }
    this.rewinding = false;
    this.cursor = 0;
    this.accum = 0;
  }
}
