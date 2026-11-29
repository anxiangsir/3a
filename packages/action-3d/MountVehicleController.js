// Seamless on-foot <-> ground vehicle <-> VTOL/jet aircraft mount & arcade driving controller.
// Extracted from LEGO Batman: Legacy of the Dark Knight (Batmobile / Tumbler / Batcycle / Batwing / Gunship).
import * as THREE from "three";

const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);
const _deltaQ = new THREE.Quaternion();

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** Rotates a named bone relative to its stored bind/rest quaternion around `axis` by `angle` rad. */
export function setBoneAxisDelta(bones, restQuats, name, axis, angle) {
  const b = bones?.[name];
  const rq = restQuats?.[name];
  if (!b || !rq) return false;
  _deltaQ.setFromAxisAngle(axis, angle);
  b.quaternion.copy(rq).multiply(_deltaQ);
  return true;
}

/**
 * Arcade ground-vehicle & VTOL/jet aircraft kinematics with skeletal wheel/kingpin/rotor/piston animation.
 * Pairs with `MountController` for GTA/Arkham-style seamless enter/exit switching.
 */
export class ArcadeVehicleController {
  constructor(opts = {}) {
    this.worldLimit = opts.worldLimit ?? 600;
    this.maxAltitude = opts.maxAltitude ?? 260;
    this.gravity = opts.gravity ?? 22;
  }

  createVehicleState({
    id,
    label = id,
    role = "car", // "car" | "bike" | "tank" | "aircraft_jet" | "aircraft_heli"
    position = new THREE.Vector3(),
    yaw = 0,
    wheelRadius = 0.48,
    group = null,
    visual = null,
    bones = null,
    restQuats = null,
    jetGlowMeshes = [],
  }) {
    const isAircraft = role === "aircraft_jet" || role === "aircraft_heli";
    return {
      id,
      label,
      role,
      isAircraft,
      position: position instanceof THREE.Vector3 ? position.clone() : new THREE.Vector3(...position),
      yaw,
      speed: 0,
      vertSpeed: 0,
      steerAngle: 0,
      rollVisual: 0,
      pitchVisual: 0,
      wheelRadius,
      wheelSpin: 0,
      rotorSpin: 0,
      pistonPhase: 0,
      group,
      visual,
      bones,
      restQuats,
      jetGlowMeshes,
    };
  }

  /**
   * Advances vehicle state by `dt` seconds.
   * @param {object} v - Vehicle state from `createVehicleState`
   * @param {number} dt
   * @param {{ throttle?: number, steer?: number, boost?: boolean, handbrake?: boolean, ascend?: number, camPitch?: number, camDragging?: boolean }} input
   * @param {{ sampleGround?: Function, resolveCapsule?: Function }} collision
   */
  step(v, dt, input = {}, collision = {}) {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const sampleGround = collision.sampleGround || (() => 0);
    const resolveCapsule = collision.resolveCapsule || (() => false);
    const throttle = input.throttle ?? 0;
    const steerIn = input.steer ?? 0;
    const boost = !!input.boost;
    const cur = v.group ? v.group.position : v.position;

    if (v.isAircraft) {
      const ascendIn = input.ascend ?? 0;
      const isJet = v.role === "aircraft_jet";
      const maxAirFwd = boost ? (isJet ? 72 : 48) : (isJet ? 44 : 30);
      const maxAirRev = isJet ? 0 : -14;

      if (throttle > 0) v.speed = Math.min(maxAirFwd, v.speed + (boost ? 42 : 24) * safeDt);
      else if (throttle < 0) v.speed = Math.max(maxAirRev, v.speed - (isJet ? 30 : 22) * safeDt);
      else {
        v.speed = lerp(v.speed, 0, Math.min(1, 2.8 * safeDt));
        if (Math.abs(v.speed) < 0.08) v.speed = 0;
      }

      // Clean altitude hold when neither ascend nor descend is pressed
      const climbTarget = ascendIn !== 0 ? ascendIn * (boost ? 26.0 : 16.5) : 0;
      v.vertSpeed = lerp(v.vertSpeed, climbTarget, Math.min(1, 7.5 * safeDt));
      if (ascendIn === 0 && Math.abs(v.vertSpeed) < 0.05) v.vertSpeed = 0;

      v.steerAngle = lerp(v.steerAngle, steerIn * 0.62, Math.min(1, 6.5 * safeDt));
      v.yaw += v.steerAngle * (isJet ? 1.85 : 2.15) * safeDt;

      cur.x = clamp(cur.x + Math.sin(v.yaw) * v.speed * safeDt, -this.worldLimit, this.worldLimit);
      cur.z = clamp(cur.z + Math.cos(v.yaw) * v.speed * safeDt, -this.worldLimit, this.worldLimit);
      cur.y = Math.min(this.maxAltitude, cur.y + v.vertSpeed * safeDt);

      if (resolveCapsule(cur, 0.8, 3.6, 2.4, 2)) v.speed *= 0.6;
      const gy = sampleGround(cur.x, cur.y + 1.8, cur.z, 1.5);
      const floorY = Math.max(0.05, gy) + 0.12;
      if (cur.y < floorY) {
        cur.y = floorY;
        if (v.vertSpeed < 0) v.vertSpeed = 0;
      }

      const speedBank = clamp(Math.abs(v.speed) / 14.0, 0.08, 1.0);
      const targetRoll = -steerIn * (isJet ? 0.54 : 0.30) * speedBank;
      const targetPitch = isJet
        ? clamp(-v.vertSpeed * 0.018, -0.38, 0.38)
        : clamp(throttle * 0.16 - v.vertSpeed * 0.008, -0.22, 0.24);
      v.rollVisual = lerp(v.rollVisual, targetRoll, Math.min(1, 7 * safeDt));
      v.pitchVisual = lerp(v.pitchVisual, targetPitch, Math.min(1, 6.5 * safeDt));
      v.rotorSpin += safeDt * (22 + Math.abs(v.speed) * 0.4 + (boost ? 12 : 0));

      if (v.group) {
        v.group.rotation.y = v.yaw;
        v.position.copy(cur);
      }
      if (v.visual) {
        v.visual.rotation.order = "YXZ";
        v.visual.rotation.set(v.pitchVisual, 0, v.rollVisual);
      }
      if (v.bones && v.restQuats) {
        setBoneAxisDelta(v.bones, v.restQuats, "Rotor_F", _axisY, v.rotorSpin);
        setBoneAxisDelta(v.bones, v.restQuats, "Rotor_B", _axisY, -v.rotorSpin);
        setBoneAxisDelta(v.bones, v.restQuats, "MainRotor", _axisZ, v.rotorSpin);
        setBoneAxisDelta(v.bones, v.restQuats, "TailRotor", _axisX, v.rotorSpin * 1.6);
      }
      for (const jm of v.jetGlowMeshes || []) {
        jm.visible = Math.abs(v.speed) > 2.0 || Math.abs(v.vertSpeed) > 1.5 || boost;
        jm.scale?.set(1, boost ? 1.65 : 1.0, 1);
      }
      return v;
    }

    // Ground vehicle mode (car / bike / tank)
    const handbrake = !!input.handbrake;
    const isBike = v.role === "bike";
    const isTank = v.role === "tank";
    const maxFwd = boost ? (isBike ? 31 : isTank ? 28.5 : 27) : (isBike ? 19.5 : isTank ? 17 : 16);
    const maxRev = -9;

    if (handbrake && !isTank) {
      v.speed = lerp(v.speed, 0, Math.min(1, 7.5 * safeDt));
    } else if (throttle > 0) {
      v.speed = Math.min(maxFwd, v.speed + (boost ? 28 : 16) * safeDt);
    } else if (throttle < 0) {
      v.speed = Math.max(maxRev, v.speed - 18 * safeDt);
    } else {
      v.speed = lerp(v.speed, 0, Math.min(1, 3.2 * safeDt));
      if (Math.abs(v.speed) < 0.05) v.speed = 0;
    }

    // Tank jump-thruster on handbrake/Space
    if (isTank && handbrake && v.vertSpeed === 0) {
      const gyNow = sampleGround(cur.x, cur.y + 0.8, cur.z);
      if (cur.y <= gyNow + 0.35) {
        v.vertSpeed = 10.5;
        v.speed = Math.max(v.speed, 18.0);
      }
    }

    v.steerAngle = lerp(v.steerAngle, steerIn * (isBike ? 0.56 : 0.48), Math.min(1, 10 * safeDt));
    const turnRate = Math.min(1, Math.abs(v.speed) / (isBike ? 3.2 : 4.2)) * (v.speed >= 0 ? 1 : -1);
    v.yaw += v.steerAngle * (isBike ? 3.6 : 3.0) * turnRate * safeDt;

    const targetLean = isBike ? -v.steerAngle * Math.min(1, Math.abs(v.speed) / 8.0) * 0.72 : 0;
    v.rollVisual = lerp(v.rollVisual, targetLean, Math.min(1, 9 * safeDt));

    const fx = Math.sin(v.yaw) * v.speed * safeDt;
    const fz = Math.cos(v.yaw) * v.speed * safeDt;
    if (Math.hypot(fx, fz) > 1e-4) {
      cur.x += fx;
      cur.z += fz;
      const colR = isBike ? 0.68 : isTank ? 1.55 : 1.42;
      if (resolveCapsule(cur, 0.55, 1.75, colR, 2)) v.speed *= 0.65;
    }
    cur.x = clamp(cur.x, -this.worldLimit, this.worldLimit);
    cur.z = clamp(cur.z, -this.worldLimit, this.worldLimit);

    const gy = sampleGround(cur.x, cur.y + 0.85, cur.z, isTank ? 1.05 : 0.75);
    if (v.vertSpeed !== 0 || cur.y > gy + 0.25) {
      v.vertSpeed -= this.gravity * safeDt;
      cur.y += v.vertSpeed * safeDt;
      if (cur.y <= Math.max(0, gy) + 0.02) {
        cur.y = Math.max(0, gy) + 0.02;
        v.vertSpeed = 0;
      }
    } else {
      cur.y = lerp(cur.y, Math.max(0, gy) + 0.02, Math.min(1, 14 * safeDt));
    }

    v.wheelSpin += (v.speed * safeDt) / Math.max(0.1, v.wheelRadius);
    v.pistonPhase += safeDt * (12 + Math.abs(v.speed) * 2.2);

    if (v.group) {
      v.group.rotation.y = v.yaw;
      v.position.copy(cur);
    }
    if (v.visual) v.visual.rotation.set(0, 0, v.rollVisual);
    if (v.bones && v.restQuats) {
      for (const wn of ["Wheel_FL", "Wheel_FR", "Wheel_BL", "Wheel_BR", "Wheel_F", "Wheel_B"]) {
        setBoneAxisDelta(v.bones, v.restQuats, wn, _axisY, v.wheelSpin);
      }
      for (const kn of ["ChassisAttach_FL", "ChassisAttach_FR", "ChassisAttach_F", "Handlebar", "FrontFork"]) {
        setBoneAxisDelta(v.bones, v.restQuats, kn, _axisX, -v.steerAngle);
      }
      setBoneAxisDelta(v.bones, v.restQuats, "SteeringWheel", _axisX, -v.steerAngle * 2.0);
    }
    for (const jm of v.jetGlowMeshes || []) {
      jm.visible = boost || v.vertSpeed > 1.0;
    }
    return v;
  }
}

/**
 * Manages mounting / dismounting between an on-foot hero and a fleet of ground/air vehicles.
 */
export class MountController {
  constructor({ maxInteractDist = 10.5, events = null } = {}) {
    this.maxInteractDist = maxInteractDist;
    this.events = events;
    this.vehicles = [];
    this.activeVehicle = null;
  }

  registerVehicle(vehicle) {
    if (!this.vehicles.includes(vehicle)) this.vehicles.push(vehicle);
    return vehicle;
  }

  unregisterVehicle(vehicle) {
    if (this.activeVehicle === vehicle) this.exit();
    const idx = this.vehicles.indexOf(vehicle);
    if (idx >= 0) this.vehicles.splice(idx, 1);
  }

  get isMounted() {
    return this.activeVehicle !== null;
  }

  findNearest(pos, maxDist = this.maxInteractDist) {
    let best = null;
    let bestD2 = maxDist * maxDist;
    for (const v of this.vehicles) {
      const vp = v.group ? v.group.position : v.position;
      const dx = vp.x - pos.x;
      const dy = vp.y - pos.y;
      const dz = vp.z - pos.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = v;
      }
    }
    return best;
  }

  enter(vehicle, { riderObject = null } = {}) {
    if (!vehicle) return false;
    this.activeVehicle = vehicle;
    if (riderObject) riderObject.visible = false;
    this.events?.emit("mount:enter", { vehicle });
    return true;
  }

  /**
   * Exits the current vehicle, computing a safe side exit position or mid-air sky-dive handoff.
   */
  exit({ riderObject = null, sampleGround = null, ejectAltitudeThreshold = 4.0 } = {}) {
    const v = this.activeVehicle;
    if (!v) return null;
    const vp = v.group ? v.group.position : v.position;
    const gy = sampleGround ? sampleGround(vp.x, vp.y + 1.0, vp.z) : 0;
    const airborneEject = v.isAircraft && vp.y - gy > ejectAltitudeThreshold;

    const sideX = Math.cos(v.yaw) * 2.6;
    const sideZ = -Math.sin(v.yaw) * 2.6;
    const exitPos = new THREE.Vector3(
      vp.x + (airborneEject ? 0 : sideX),
      airborneEject ? vp.y - 1.2 : Math.max(gy, vp.y),
      vp.z + (airborneEject ? 0 : sideZ),
    );
    const exitVel = airborneEject
      ? new THREE.Vector3(Math.sin(v.yaw) * Math.max(12, v.speed), Math.max(0, v.vertSpeed * 0.3), Math.cos(v.yaw) * Math.max(12, v.speed))
      : new THREE.Vector3();

    this.activeVehicle = null;
    if (riderObject) {
      riderObject.position?.copy(exitPos);
      riderObject.visible = true;
    }
    const result = { vehicle: v, exitPos, exitVel, airborneEject, yaw: v.yaw };
    this.events?.emit("mount:exit", result);
    return result;
  }

  toggle(riderPos, opts = {}) {
    if (this.activeVehicle) return { action: "exit", ...this.exit(opts) };
    const near = this.findNearest(riderPos, opts.maxDist ?? this.maxInteractDist);
    if (!near) return null;
    this.enter(near, opts);
    return { action: "enter", vehicle: near };
  }
}
