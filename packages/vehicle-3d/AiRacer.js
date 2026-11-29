// Competitive Off-Road Drivatar AI Brain:
// - Pre-bakes a full-circuit Outside-Apex-Outside racing line and 2-pass backwards braking speed profile
// - Full-throttle straightaways, late trail-braking into corners, and velocity-vector PD counter-steer on loose dirt
// - Forward obstacle-cone avoidance around boulders/towers + committed slipstream overtaking corridors
// - Checkpoint gate-width funneling (zero missed gates) and adaptive pack racing pressure
const GRAVITY = 9.81;

export const AI_DIFFICULTIES = {
  novice: { label: "新手", skill: 0.84, rubberCatchup: 0.02, rubberWait: 0.14 },
  skilled: { label: "老手", skill: 0.93, rubberCatchup: 0.05, rubberWait: 0.10 },
  expert: { label: "专家", skill: 1.00, rubberCatchup: 0.08, rubberWait: 0.07 },
  unbeatable: { label: "不可战胜", skill: 1.06, rubberCatchup: 0.11, rubberWait: 0.03 },
};

export class AiRacer {
  constructor(vehicle, terrain, opts = {}) {
    this.vehicle = vehicle;
    this.terrain = terrain;
    this.baseSkill = opts.skill ?? 0.98;
    this.skill = this.baseSkill;
    this.preferredLane = opts.laneOffset ?? 0;
    this.laneBias = Math.max(-2.2, Math.min(2.2, this.preferredLane * 0.35));
    this.passingCfg = opts.passingCfg || {};

    this.dynLineInterval = parseFloat(this.passingCfg.TimeBetweenDynamicLineUpdates || "0.14");
    this.reverseAfterStoppedSec = parseFloat(this.passingCfg.ReverseAfterBeingStoppedAvoidingForThisLong || "0.85");
    this.stoppedSpeedThreshold = parseFloat(this.passingCfg.SpeedConsideredStoppedWhenAvoiding || "1.2");

    this.reset();
    this._bakeTrackProfile();
  }

  /** Clears per-race driving state (overtake commitment, stuck recovery, rubber banding) for a grid restart. */
  reset() {
    this.dynLineTimer = 0;
    this.passOffset = 0;
    this.targetPassOffset = 0;
    this.committedPassSide = 0;
    this.passLockTimer = 0;
    this.obstacleOffset = 0;
    this.stuckTimer = 0;
    this.reverseTimer = 0;
    this.reverseSteer = 0;
    this.handbrakePulse = 0;
    this.raceS = 0;
    this.rubberMul = 1.0;
  }

  setDifficulty(presetKeyOrSkill) {
    if (typeof presetKeyOrSkill === "number") {
      this.skill = Math.max(0.75, Math.min(1.12, presetKeyOrSkill));
      return;
    }
    const p = AI_DIFFICULTIES[presetKeyOrSkill];
    if (p) {
      // Preserve slight per-car personality spread around the chosen difficulty tier.
      const spread = (this.baseSkill - 0.96) * 0.35;
      this.skill = Math.max(0.78, Math.min(1.10, p.skill + spread));
    }
  }

  _bakeTrackProfile() {
    const t = this.terrain;
    const n = t.sampleCount;
    const total = t.totalLength;
    const ds = total / Math.max(1, n);
    const span = Math.max(4, Math.min(10, Math.round(24 / Math.max(1, ds))));

    const signedCurv = new Float32Array(n);
    const rawApex = new Float32Array(n);
    const vProfile = new Float32Array(n);
    const maxCarSpd = Math.max(54, (this.vehicle?.maxSpeed || 60) * 1.04);

    const absShortSpan = Math.max(2, Math.round(9 / Math.max(1, ds)));
    // 1. Signed corner curvature (+ = right turn along +R normal, - = left turn along -R normal)
    for (let i = 0; i < n; i++) {
      const a = t.samples[(i - span + n) % n];
      const b = t.samples[i];
      const c = t.samples[(i + span) % n];
      const dtx = c.tx - a.tx;
      const dtz = c.tz - a.tz;
      const turnRight = dtx * b.rx + dtz * b.rz;
      const chord = Math.max(1, 2 * span * ds);
      signedCurv[i] = turnRight / chord;

      // Also measure tight local hairpin curvature over ~18m chord so sharp chicanes/hairpins are never averaged out!
      const sa = t.samples[(i - absShortSpan + n) % n];
      const sc = t.samples[(i + absShortSpan) % n];
      const localTurn = Math.hypot(sc.tx - sa.tx, sc.tz - sa.tz) / Math.max(1, 2 * absShortSpan * ds);

      const hw = t.halfWidth * (b.widthMul || 1);
      const usableHalf = Math.max(2.0, hw * 0.56);
      // Cut toward inside apex on corners, setup slightly wide entering the turn
      const aheadC = t.samples[(i + span * 2) % n];
      const upcomingTurn = (aheadC.tx - b.tx) * b.rx + (aheadC.tz - b.tz) * b.rz;
      const apexPull = Math.max(-1, Math.min(1, turnRight * 2.8)) * usableHalf;
      const entryWide = Math.abs(turnRight) < 0.06
        ? -Math.max(-1, Math.min(1, upcomingTurn * 1.9)) * (usableHalf * 0.42)
        : 0;
      rawApex[i] = Math.max(-usableHalf, Math.min(usableHalf, apexPull + entryWide));

      const absCurv = Math.max(Math.abs(signedCurv[i]), localTurn * 0.92);
      const effRadius = absCurv > 1e-4 ? (1 / absCurv) * 1.06 : 9999;
      const surfInfo = t.sampleAt(b.x, b.z);
      // Calibrated to real loose-dirt 4-wheel lateral grip (~0.68g including crests/undulations) so AI hits every hairpin gate cleanly!
      const surfMu = (surfInfo.surface?.frictionScale ?? 0.92) * 0.68;
      vProfile[i] = Math.min(maxCarSpd, Math.sqrt(surfMu * GRAVITY * effRadius));
    }

    // 2. Smooth the apex racing line so steering transitions are silky rather than jerky
    const smoothApex = new Float32Array(n);
    const win = 5;
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let k = -win; k <= win; k++) {
        acc += rawApex[(i + k + n) % n];
      }
      smoothApex[i] = acc / (win * 2 + 1);
    }

    // 3. Two-pass backwards braking envelope calibrated to off-road loose dirt braking deceleration (6.4 m/s²)
    const brakeDecel = 6.4;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = n - 1; i >= 0; i--) {
        const nextV = vProfile[(i + 1) % n];
        const maxEntry = Math.sqrt(nextV * nextV + 2 * brakeDecel * ds);
        if (maxEntry < vProfile[i]) vProfile[i] = maxEntry;
      }
    }

    this._ds = ds;
    this._signedCurv = signedCurv;
    this._apexOffset = smoothApex;
    this._vProfile = vProfile;
  }

  _sampleProfileAt(s, arr) {
    const n = this.terrain.sampleCount;
    const total = this.terrain.totalLength;
    const wrapped = ((s % total) + total) % total;
    const f = wrapped / this._ds;
    const i0 = Math.floor(f) % n;
    const t = f - Math.floor(f);
    return arr[i0] * (1 - t) + arr[(i0 + 1) % n] * t;
  }

  computeControls(dt, allVehicles = [], allowDrive = true, nextCheckpoint = null, progressDeltaToPlayer = 0) {
    if (!allowDrive) {
      return { throttle: 0, brake: 1, steer: 0, handbrake: true };
    }

    const v = this.vehicle;
    const t = this.terrain;
    const closest = t.closestTrackPoint(v.position.x, v.position.z, 3);
    this.raceS = closest.s;

    const sy = Math.sin(v.yaw);
    const cy = Math.cos(v.yaw);

    // 1. Fast stuck detection & smart obstacle-clearing reverse recovery
    if (Math.abs(v.speed) < this.stoppedSpeedThreshold) {
      this.stuckTimer += dt;
      if (this.stuckTimer > this.reverseAfterStoppedSec) {
        this.reverseTimer = 0.95;
        this.stuckTimer = 0;
        // Steer opposite to lateral offset while reversing so the nose swings back toward track center
        this.reverseSteer = closest.lateral >= 0 ? 0.85 : -0.85;
      }
    } else {
      this.stuckTimer = Math.max(0, this.stuckTimer - dt * 2.5);
    }

    if (this.reverseTimer > 0) {
      this.reverseTimer -= dt;
      return { throttle: 0, brake: 1.0, steer: this.reverseSteer, handbrake: false };
    }

    // 2. Adaptive pack racing pace: push harder when trailing player, ease slightly only when far ahead
    let targetRubber = 1.0;
    if (progressDeltaToPlayer < -18) {
      targetRubber = 1.0 + Math.min(0.09, (-progressDeltaToPlayer / 180) * 0.09);
    } else if (progressDeltaToPlayer > 95) {
      targetRubber = 1.0 - Math.min(0.08, ((progressDeltaToPlayer - 95) / 220) * 0.08);
    }
    this.rubberMul += (targetRubber - this.rubberMul) * Math.min(1, dt * 2.0);

    // 3. Overtaking & obstacle corridor scan (zero allocations)
    if (this.passLockTimer > 0) this.passLockTimer = Math.max(0, this.passLockTimer - dt);
    this.dynLineTimer -= dt;
    let slipstreamBoost = 0;

    if (this.dynLineTimer <= 0) {
      this.dynLineTimer = this.dynLineInterval;

      // 3A. Scan rival vehicles ahead AND behind for slipstream overtaking, side-by-side rub room & inside-line corner defense!
      let blockedAhead = false;
      let blockerLat = 0;
      let nearestAheadDist = 999;
      let challengerBehind = false;
      let challengerLat = 0;
      let sideRubPush = 0;

      for (let i = 0; i < allVehicles.length; i++) {
        const other = allVehicles[i];
        if (other === v) continue;
        const dx = other.position.x - v.position.x;
        const dz = other.position.z - v.position.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.1 || d > 28.0) continue;

        const fwdDot = dx * sy + dz * cy;
        const sideDot = dx * cy - dz * sy; // +left, -right in vehicle frame
        if (fwdDot > 1.8 && fwdDot < 25.0 && Math.abs(sideDot) < 3.6) {
          if (fwdDot < nearestAheadDist) {
            nearestAheadDist = fwdDot;
            blockedAhead = true;
            blockerLat = closest.lateral - sideDot;
          }
        } else if (Math.abs(fwdDot) <= 3.6 && Math.abs(sideDot) < 3.5) {
          // Door-to-door alongside: hold firm racing room without steering blindly into rival's center!
          const awayR = sideDot >= 0 ? 1 : -1;
          sideRubPush += awayR * (3.5 - Math.abs(sideDot)) * 0.52;
        } else if (fwdDot < -1.8 && fwdDot > -17.0 && Math.abs(sideDot) < 5.2 && other.speed > v.speed - 2.5) {
          challengerBehind = true;
          challengerLat = closest.lateral - sideDot;
        }
      }

      const hw = t.halfWidth * (closest.sample.widthMul || 1);
      const safeEdge = Math.max(2.5, hw * 0.68);
      const upcomingCurv = this._sampleProfileAt(closest.s + 26, this._signedCurv);

      if (blockedAhead) {
        if (this.passLockTimer <= 0 || this.committedPassSide === 0) {
          // Prefer late-braking dive up the INSIDE of upcoming corners if room exists!
          const insideDir = upcomingCurv > 0.008 ? 1 : (upcomingCurv < -0.008 ? -1 : 0);
          const roomRight = safeEdge - blockerLat;
          const roomLeft = safeEdge + blockerLat;
          if (insideDir === 1 && roomRight > 2.8) this.committedPassSide = 1;
          else if (insideDir === -1 && roomLeft > 2.8) this.committedPassSide = -1;
          else this.committedPassSide = roomRight >= roomLeft ? 1 : -1;
          this.passLockTimer = 1.65;
        }
        this.targetPassOffset = blockerLat + this.committedPassSide * 3.8 - this._sampleProfileAt(closest.s + 18, this._apexOffset);
      } else if (challengerBehind && Math.abs(upcomingCurv) > 0.007) {
        // Defend the inside corner apex against a fast-closing rival!
        const insideSign = upcomingCurv > 0 ? 1 : -1;
        const defendLat = insideSign * Math.min(safeEdge * 0.65, 3.6);
        const blendedDef = challengerLat * 0.35 + defendLat * 0.65;
        this.targetPassOffset = blendedDef - this._sampleProfileAt(closest.s + 18, this._apexOffset) + sideRubPush;
      } else if (this.passLockTimer <= 0) {
        this.committedPassSide = 0;
        this.targetPassOffset = this.laneBias * 0.45 + sideRubPush;
      }

      // 3B. Forward obstacle cone scan (avoid boulders, towers & grandstands cleanly)
      let obsPush = 0;
      const obsList = t.obstacles;
      for (let i = 0; i < obsList.length; i++) {
        const ob = obsList[i];
        const dx = ob.x - v.position.x;
        const dz = ob.z - v.position.z;
        const fwd = dx * sy + dz * cy;
        if (fwd < 1.0 || fwd > 34.0) continue;
        const lat = dx * cy - dz * sy; // +left, -right
        const clearNeed = ob.radius + v.collisionRadius + 1.85;
        if (Math.abs(lat) < clearNeed) {
          // Push away in track +R (+right is -lat)
          const pushDir = lat >= 0 ? 1 : -1; // obstacle is on left (+lat) -> push right (+R)
          const urgency = (1 - fwd / 34.0) * (clearNeed - Math.abs(lat) + 1.4);
          obsPush += pushDir * urgency * 1.6;
        }
      }
      this.obstacleOffset = Math.max(-safeEdge * 0.85, Math.min(safeEdge * 0.85, obsPush));
    }

    if (this.committedPassSide !== 0) slipstreamBoost = 1.8;
    this.passOffset += (this.targetPassOffset - this.passOffset) * Math.min(1, dt * 5.5);

    // 4. Target lookahead point along pre-baked Outside-Apex-Outside racing line
    const spd = Math.max(0, v.speed);
    const lookDist = Math.max(12.5, Math.min(31.0, 10.5 + spd * 0.42));
    const targetS = closest.s + lookDist;
    const ahead = t.pointAtDistance(targetS);
    const maxLat = t.halfWidth * (ahead.widthMul || 1) * 0.65;

    let desiredLat = this._sampleProfileAt(targetS, this._apexOffset) * 0.78 + this.passOffset + this.obstacleOffset;
    desiredLat = Math.max(-maxLat, Math.min(maxLat, desiredLat));

    // Funnel cleanly inside the upcoming checkpoint gate width so AI never misses a gate!
    let tx = ahead.x + ahead.rx * desiredLat;
    let tz = ahead.z + ahead.rz * desiredLat;
    if (nextCheckpoint) {
      const cdx = nextCheckpoint.x - v.position.x;
      const cdz = nextCheckpoint.z - v.position.z;
      const cpDist = Math.hypot(cdx, cdz);
      if (cpDist < 72.0) {
        const blend = 1.0 - Math.max(0, (cpDist - 14.0) / 58.0);
        const safeGateHalf = Math.max(2.2, (nextCheckpoint.width || 22) * 0.36);
        const clampedGateLat = Math.max(-safeGateHalf, Math.min(safeGateHalf, desiredLat));
        const gx = nextCheckpoint.x + nextCheckpoint.rx * clampedGateLat;
        const gz = nextCheckpoint.z + nextCheckpoint.rz * clampedGateLat;
        tx += (gx - tx) * blend * 0.85;
        tz += (gz - tz) * blend * 0.85;
      }
    }

    // 5. Velocity-blended PD steering + oversteer stabilization
    const desiredYaw = Math.atan2(tx - v.position.x, tz - v.position.z);
    let headingErr = desiredYaw - v.yaw;
    while (headingErr > Math.PI) headingErr -= Math.PI * 2;
    while (headingErr < -Math.PI) headingErr += Math.PI * 2;

    const hSpd = Math.hypot(v.velocity.x, v.velocity.z);
    let velSlip = 0;
    if (hSpd > 6.0) {
      const velYaw = Math.atan2(v.velocity.x, v.velocity.z);
      velSlip = velYaw - v.yaw;
      while (velSlip > Math.PI) velSlip -= Math.PI * 2;
      while (velSlip < -Math.PI) velSlip += Math.PI * 2;
    }

    const counterSteer = Math.abs(velSlip) > 0.28 ? velSlip * 0.38 : 0;
    const steerCmd = headingErr * 2.45 + counterSteer - v.yawRate * 0.14;
    const steer = Math.max(-1, Math.min(1, steerCmd));

    // 6. Speed target from backwards-integrated braking profile (100% WOT on straights & corner exits!)
    const brakeProbeDist = Math.min(34.0, 6.0 + spd * 0.52);
    const profNow = this._sampleProfileAt(closest.s + 4.0, this._vProfile);
    const profMid = this._sampleProfileAt(closest.s + brakeProbeDist * 0.55, this._vProfile);
    const profAhead = this._sampleProfileAt(closest.s + brakeProbeDist, this._vProfile);
    const offTrackPenalty = Math.abs(closest.lateral) > t.halfWidth ? 0.82 : 1.0;
    const skillScale = (0.90 + (this.skill - 0.85) * 0.65) * this.rubberMul * offTrackPenalty;
    const targetSpeed = Math.min(
      (v.maxSpeed || 62) * Math.min(1.04, skillScale),
      Math.min(profNow, profMid, profAhead) * skillScale + slipstreamBoost,
    );

    let throttle = 0;
    let brake = 0;
    let handbrake = false;

    const speedDiff = targetSpeed - spd;
    if (speedDiff >= -0.8) {
      // Pin throttle at 100% unless severely sideways off-course
      const slidePenalty = Math.abs(velSlip) > 0.62 ? 0.35 : 0.0;
      throttle = Math.max(0.35, Math.min(1.0, 1.0 - slidePenalty));
    } else {
      const overSpeed = -speedDiff;
      if (overSpeed > 2.2) {
        brake = Math.min(1.0, overSpeed * 0.14);
        throttle = 0;
      } else {
        // Trail-lift into medium corners without stabbing brakes
        throttle = 0.22;
      }
    }

    // Crisp rally flick handbrake ONLY at tight hairpin turn-in if carrying excess entry speed
    if (this.handbrakePulse > 0) {
      this.handbrakePulse -= dt;
      handbrake = true;
    } else if (Math.abs(headingErr) > 0.78 && spd > 24 && spd > targetSpeed + 3.5 && Math.abs(velSlip) < 0.32) {
      this.handbrakePulse = 0.14;
      handbrake = true;
    }

    return { throttle, brake, steer, handbrake };
  }
}
