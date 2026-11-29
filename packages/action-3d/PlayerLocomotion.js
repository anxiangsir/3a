// Grounded character locomotion solver matching UE5 CharacterMovementComponent::CalcVelocity,
// 0.3s sharp-turn input filter, and dual-stage (PriTargetYaw 1000 deg/s + RInterpTo SecTargetYaw) yaw smoothing.
import * as THREE from "three";
import { DEG, wrapAngle, curveAt } from "./math.js";

export class PlayerLocomotion {
  constructor(locoExtra, movementData, filterSec = 0.3) {
    this.vel = new THREE.Vector3();
    this.lockedDir = new THREE.Vector3();
    this._out = {
      vel: this.vel,
      yaw: 0,
      isSharpTurn: false,
      filteredDir: null,
      justSharpTurned: false,
      sharpTurnAngle: 0,
      sharpTurnSpeed: 0,
    };
    this.configure(locoExtra, movementData, filterSec);
    this.reset(0);
  }

  configure(locoExtra, movementData, filterSec = 0.3) {
    this.gait = locoExtra?.gaitCurves || null;
    this.M = movementData;
    this.filterSec = filterSec;
  }

  reset(yaw = 0) {
    this.vel.set(0, 0, 0);
    this.priYaw = yaw;
    this.secYaw = yaw;
    this.lastInputYaw = yaw;
    this.filterTimer = 0;
    this.lockedDir.set(0, 0, 0);
    this.waitRot = false;
    this.inSharpTurn = false;
    this.sharpTurnAngle = 0;
    this.sharpTurnSpeed = 0;
  }

  step({ rawDir, gait, sideWalking, lockDir, yaw, dt }) {
    // Re-anchor dual-stage yaw if external code (attacks, dodge, teleport) rotated the character
    if (Math.abs(wrapAngle(yaw - this.secYaw)) > 1e-4) {
      this.priYaw = yaw;
      this.secYaw = yaw;
    }

    // 1. Sharp-turn input filter (0.3s): free > 60 deg, sideWalking > 90 deg
    this.filterTimer = Math.max(0, this.filterTimer - dt);
    const speed = this.vel.length();
    let justSharpTurned = false;
    if (rawDir && this.filterTimer <= 0 && speed > 0.1) {
      const velYaw = Math.atan2(this.vel.x, this.vel.z);
      const inYaw = Math.atan2(rawDir.x, rawDir.z);
      const turnAngle = wrapAngle(inYaw - velYaw);
      const thresh = (sideWalking ? 90 : 60) * DEG;
      if (Math.abs(turnAngle) > thresh) {
        this.lockedDir.copy(rawDir);
        this.filterTimer = this.filterSec;
        this.inSharpTurn = true;
        this.sharpTurnAngle = turnAngle;
        this.sharpTurnSpeed = speed;
        justSharpTurned = true;
      }
    }
    if (!rawDir || this.filterTimer <= 0) this.inSharpTurn = false;
    const dir = this.filterTimer > 0 ? this.lockedDir : rawDir;

    // 2. UE UCharacterMovementComponent::CalcVelocity
    const curves = sideWalking ? this.gait?.lock : this.gait?.free;
    const friction = curveAt(curves?.friction, gait, 6);
    const accel = curveAt(curves?.accel, Math.max(gait, 1), 18);
    const decel = curveAt(curves?.decel, gait, 40);
    let maxSpd = gait === 3 ? this.M.sprint : gait === 2 ? this.M.run : gait === 1 ? this.M.walk : 0;
    if (sideWalking && dir && Math.abs(wrapAngle(Math.atan2(dir.x, dir.z) - yaw)) > Math.PI / 2) {
      maxSpd *= this.M.backwardRate ?? 1;
    }
    if (dir && maxSpd > 0) {
      let curSpd = speed;
      if (curSpd > maxSpd) {
        const drop = (curSpd * friction + decel) * dt;
        curSpd = Math.max(maxSpd, curSpd - drop);
        this.vel.setLength(curSpd);
      }
      const k = Math.min(1, friction * dt);
      this.vel.x -= (this.vel.x - dir.x * curSpd) * k;
      this.vel.z -= (this.vel.z - dir.z * curSpd) * k;
      this.vel.addScaledVector(dir, accel * dt);
      if (this.vel.length() > maxSpd) this.vel.setLength(maxSpd);
    } else if (speed > 0) {
      const drop = (speed * friction + decel) * dt;
      if (speed <= drop) this.vel.set(0, 0, 0);
      else this.vel.setLength(speed - drop);
    }

    // 3. Dual-stage rotation target: PriTargetYaw (1000 deg/s) -> SecTargetYaw (RInterpTo 4 / 6 / 15)
    let nextYaw = yaw;
    if (sideWalking && lockDir) {
      const want = Math.atan2(lockDir.x, lockDir.z);
      const stepRad = (this.M.bigTurnSpeed ?? 540) * DEG * dt;
      const d = wrapAngle(want - yaw);
      nextYaw = wrapAngle(yaw + (Math.abs(d) <= stepRad ? d : Math.sign(d) * stepRad));
      this.priYaw = this.secYaw = nextYaw;
    } else {
      if (dir) {
        this.lastInputYaw = Math.atan2(dir.x, dir.z);
        this.waitRot = gait === 1 && this.vel.length() < 0.2;
      }
      if (dir || this.waitRot) {
        const pStep = 1000 * DEG * dt;
        const pd = wrapAngle(this.lastInputYaw - this.priYaw);
        this.priYaw = wrapAngle(this.priYaw + (Math.abs(pd) <= pStep ? pd : Math.sign(pd) * pStep));
        const interp = !dir && this.waitRot ? 15 : gait === 1 ? 4 : 6;
        this.secYaw = wrapAngle(this.secYaw + wrapAngle(this.priYaw - this.secYaw) * Math.min(1, interp * dt));
        if (Math.abs(wrapAngle(this.lastInputYaw - this.secYaw)) < 0.03) this.waitRot = false;
        nextYaw = this.secYaw;
      }
    }

    const out = this._out;
    out.yaw = nextYaw;
    out.isSharpTurn = this.inSharpTurn;
    out.filteredDir = dir;
    out.justSharpTurned = justSharpTurned;
    out.sharpTurnAngle = this.sharpTurnAngle;
    out.sharpTurnSpeed = this.sharpTurnSpeed;
    return out;
  }
}
