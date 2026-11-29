// Open-world vertical traversal controller: Grapple Anchor Registry + Smart Lock-On +
// High-speed Zip & Boost + Aerodynamic Sky Gliding (dive-for-speed / pull-up lift) +
// Rooftop Ledge Mantle + Wall-Slide / Wall-Kick.
// Extracted from LEGO Batman: Legacy of the Dark Knight (Gotham web demo).
import * as THREE from "three";

const _proj = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _delta = new THREE.Vector3();
const _moveDir = new THREE.Vector3();

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function wrapDeltaAngle(target, current) {
  let d = target - current;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Probes an anchor point and nearby inward rooftop offsets to locate a solid landing spot.
 */
export function findSolidLandingNear(ax, ay, az, approachX, approachZ, sampleGround, isBlocked) {
  const offsets = [
    [0, 0],
    [approachX * 0.9, approachZ * 0.9],
    [approachX * 1.8, approachZ * 1.8],
    [approachX * 2.8, approachZ * 2.8],
    [-approachX * 0.9, -approachZ * 0.9],
    [approachZ * 1.4, -approachX * 1.4],
    [-approachZ * 1.4, approachX * 1.4],
  ];
  for (let i = 0; i < offsets.length; i++) {
    const px = ax + offsets[i][0];
    const pz = az + offsets[i][1];
    const gy = sampleGround ? sampleGround(px, ay + 1.8, pz, 2.2) : ay;
    const blocked = isBlocked ? isBlocked(px, gy + 0.08, pz, 0.34) : false;
    if (gy >= ay - 3.2 && !blocked) {
      return { x: px, y: gy + 0.06, z: pz, hasRoof: true };
    }
  }
  return { x: ax, y: ay + 0.35, z: az, hasRoof: false };
}

/**
 * Full open-world hero vertical traversal state machine:
 * - On-foot walk / sprint / double-jump / coyote-time / wall-slide / wall-kick
 * - Chunk-scoped grapple anchor discovery + smart camera-facing lock-on
 * - Grapple shoot -> high-speed pull -> Arkham-style grapple boost launch
 * - Aerodynamic cape/wing gliding (dive converts altitude to speed; pull-up converts speed to climb)
 * - Automatic rooftop ledge mantling
 */
export class GrappleGliderController {
  constructor(opts = {}) {
    this.worldLimit = opts.worldLimit ?? 600;
    this.minGrappleDist = opts.minGrappleDist ?? 4.5;
    this.maxGrappleDist = opts.maxGrappleDist ?? 105;
    this.grappleShootDuration = opts.grappleShootDuration ?? 0.14;
    this.grapplePullSpeed = opts.grapplePullSpeed ?? 34;
    this.boostHorizSpeed = opts.boostHorizSpeed ?? 15.5;
    this.boostVertSpeed = opts.boostVertSpeed ?? 18.5;
    this.walkSpeed = opts.walkSpeed ?? 5.4;
    this.sprintSpeed = opts.sprintSpeed ?? 10.8;
    this.gravity = opts.gravity ?? 23.0;
    this.fallGravity = opts.fallGravity ?? 32.0;
    this.jumpCutGravity = opts.jumpCutGravity ?? 46.0;
    this.terminalVelocity = opts.terminalVelocity ?? 38.0;
    this.headHeight = opts.headHeight ?? 1.65;
    this.jumpSpeed = opts.jumpSpeed ?? 9.2;
    this.doubleJumpSpeed = opts.doubleJumpSpeed ?? 8.4;
    this.maxAltitude = opts.maxAltitude ?? 180;
    this.levelGlidePitch = opts.levelGlidePitch ?? 0.28;
    this.events = opts.events ?? null;

    this.anchors = [];

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.onGround = true;
    this.coyoteTimer = 0;
    this.wallTouchTimer = 0;
    this.wallNormal = new THREE.Vector3();
    this.airJumpsLeft = 1;

    this.mode = "on_foot"; // "on_foot" | "grapple_shoot" | "grapple_pull" | "glide" | "mantle"
    this.grapple = {
      active: false,
      phase: "none",
      timer: 0,
      target: new THREE.Vector3(),
      startPos: new THREE.Vector3(),
      lockedTarget: null,
      boostQueued: false,
    };

    this.gliding = false;
    this.glideDiving = false;
    this.glideSpeed = 14;
    this.glideBank = 0;
    this.glidePitchVisual = 0;

    this.mantle = {
      active: false,
      timer: 0,
      duration: 0.24,
      startPos: new THREE.Vector3(),
      endPos: new THREE.Vector3(),
    };
  }

  addAnchor({ pos, chunkId = "base", label = "Grapple Point", priority = false }) {
    const v = pos instanceof THREE.Vector3 ? pos.clone() : new THREE.Vector3(pos[0] ?? pos.x, pos[1] ?? pos.y, pos[2] ?? pos.z);
    const entry = { pos: v, chunkId, label, priority: !!priority };
    this.anchors.push(entry);
    return entry;
  }

  removeChunkAnchors(chunkId) {
    for (let i = this.anchors.length - 1; i >= 0; i--) {
      if (this.anchors[i].chunkId === chunkId) this.anchors.splice(i, 1);
    }
  }

  clearAnchors() {
    this.anchors.length = 0;
  }

  /**
   * Scans an ObbSpatialGrid (or raw cell map) for walkable building rooftops belonging to `chunkId`
   * and registers deduplicated grapple anchors.
   */
  registerChunkRooftops(chunkId, obbGrid, {
    category = "building",
    minHeight = 6.5,
    maxHeight = 125,
    minFootprint = 1.5,
    bucketSize = 12,
  } = {}) {
    this.removeChunkAnchors(chunkId);
    const grid = obbGrid?.grid || obbGrid;
    if (!grid) return 0;

    const roofBuckets = new Map();
    for (const list of grid.values()) {
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        if (b.chunkId !== chunkId || (category && b.cat !== category)) continue;
        if (b.maxY < minHeight || b.maxY > maxHeight) continue;
        const footX = b.useObb ? b.hx * 2 : b.maxX - b.minX;
        const footZ = b.useObb ? b.hz * 2 : b.maxZ - b.minZ;
        if (footX < minFootprint || footZ < minFootprint) continue;
        const cx = b.useObb ? b.cx : (b.minX + b.maxX) * 0.5;
        const cz = b.useObb ? b.cz : (b.minZ + b.maxZ) * 0.5;
        if (Math.abs(cx) > this.worldLimit || Math.abs(cz) > this.worldLimit) continue;
        const key = `${Math.round(cx / bucketSize)},${Math.round(cz / bucketSize)}`;
        const prev = roofBuckets.get(key);
        if (!prev || b.maxY > prev.y) roofBuckets.set(key, { x: cx, y: b.maxY, z: cz });
      }
    }

    let added = 0;
    for (const r of roofBuckets.values()) {
      this.addAnchor({
        chunkId,
        pos: new THREE.Vector3(r.x, r.y + 0.12, r.z),
        label: `Rooftop (${Math.round(r.y)}m)`,
        priority: false,
      });
      added++;
    }
    return added;
  }

  /**
   * Selects the best grapple anchor ahead of the camera with horizontal facing dot,
   * ideal distance curve, screen projection clamping, and priority boost.
   */
  findBestTarget(camera, {
    viewportWidth = 1280,
    viewportHeight = 720,
    minDot = 0.45,
    idealDist = 24,
    padX = 76,
    padTop = 86,
    padBottom = 96,
    camDirOverride = null,
  } = {}) {
    const heroPos = this.position;
    if (camDirOverride) {
      _camDir.copy(camDirOverride);
    } else if (camera?.getWorldDirection) {
      camera.getWorldDirection(_camDir);
    } else {
      _camDir.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    }
    const camHorizLen = Math.hypot(_camDir.x, _camDir.z) || 1;
    const camFx = _camDir.x / camHorizLen;
    const camFz = _camDir.z / camHorizLen;

    let best = null;
    let bestScore = Infinity;
    const minDy = (this.gliding || heroPos.y > 8.0) ? -8.0 : 2.5;

    for (let i = 0; i < this.anchors.length; i++) {
      const a = this.anchors[i];
      const dx = a.pos.x - heroPos.x;
      const dy = a.pos.y - heroPos.y;
      const dz = a.pos.z - heroPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < this.minGrappleDist || dist > this.maxGrappleDist) continue;
      if (dy < minDy) continue;

      const hDist = Math.hypot(dx, dz) || 1;
      const hDot = (dx / hDist) * camFx + (dz / hDist) * camFz;
      if (hDot < minDot) continue;

      let screenX = viewportWidth * 0.5;
      let screenY = viewportHeight * 0.4;
      let isAbove = false;
      if (camera?.projectionMatrix) {
        _proj.copy(a.pos).project(camera);
        if (_proj.z > 1.0) continue;
        const rawX = (_proj.x * 0.5 + 0.5) * viewportWidth;
        const rawY = (-_proj.y * 0.5 + 0.5) * viewportHeight;
        isAbove = rawY < padTop;
        screenX = clamp(rawX, padX, viewportWidth - padX);
        screenY = clamp(rawY, padTop, viewportHeight - padBottom);
      }

      const score = (1 - hDot) * 45 + Math.abs(dist - idealDist) * 0.35 - (a.priority ? 4.0 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = {
          anchor: a,
          pos: a.pos.clone(),
          label: isAbove ? `↑ ${a.label}` : a.label,
          dist: Math.round(dist),
          screenX,
          screenY,
          score,
        };
      }
    }
    this.grapple.lockedTarget = best;
    return best;
  }

  fireGrapple(target = this.grapple.lockedTarget) {
    if (!target?.pos) return false;
    const g = this.grapple;
    g.active = true;
    g.phase = "shoot";
    g.timer = 0;
    g.target.copy(target.pos);
    g.startPos.copy(this.position);
    g.boostQueued = false;
    this.mode = "grapple_shoot";
    this.onGround = false;
    this.gliding = false;
    this.glideDiving = false;
    this.velocity.set(0, 0, 0);
    const dx = g.target.x - this.position.x;
    const dz = g.target.z - this.position.z;
    if (Math.hypot(dx, dz) > 0.2) this.yaw = Math.atan2(dx, dz);
    this.events?.emit("traversal:grapple", { phase: "shoot", target: g.target.clone() });
    return true;
  }

  triggerBoost() {
    const g = this.grapple;
    if (!g.active) return false;
    _delta.subVectors(g.target, this.position);
    const hLen = Math.hypot(_delta.x, _delta.z) || 1;
    const fwdX = _delta.x / hLen;
    const fwdZ = _delta.z / hLen;
    g.active = false;
    g.phase = "none";
    this.velocity.set(fwdX * this.boostHorizSpeed, this.boostVertSpeed, fwdZ * this.boostHorizSpeed);
    this.yaw = Math.atan2(fwdX, fwdZ);
    this.onGround = false;
    this.gliding = true;
    this.glideDiving = false;
    this.glideSpeed = Math.max(16.5, this.boostHorizSpeed + 1.0);
    this.mode = "glide";
    this.events?.emit("traversal:boost", { velocity: this.velocity.clone() });
    return true;
  }

  enterGlide() {
    this.gliding = true;
    this.glideDiving = false;
    const hSpd = Math.hypot(this.velocity.x, this.velocity.z);
    this.glideSpeed = clamp(hSpd + 4.5, 12.5, 22);
    this.velocity.y = Math.max(this.velocity.y, -2.0);
    this.mode = "glide";
    this.events?.emit("traversal:glide", { active: true });
    return true;
  }

  exitGlide() {
    if (!this.gliding) return false;
    this.gliding = false;
    this.glideDiving = false;
    this.mode = "on_foot";
    this.events?.emit("traversal:glide", { active: false });
    return true;
  }

  jump() {
    if (this.grapple.active) {
      return this.triggerBoost();
    }
    if (this.onGround || this.coyoteTimer > 0) {
      this.velocity.y = this.jumpSpeed;
      this.onGround = false;
      this.coyoteTimer = 0;
      this.events?.emit("traversal:jump", { kind: "ground" });
      return true;
    }
    if (this.wallTouchTimer > 0) {
      this.velocity.x = this.wallNormal.x * 8.5;
      this.velocity.z = this.wallNormal.z * 8.5;
      this.velocity.y = this.jumpSpeed * 0.96;
      this.yaw = Math.atan2(this.wallNormal.x, this.wallNormal.z);
      this.wallTouchTimer = 0;
      this.events?.emit("traversal:jump", { kind: "wall" });
      return true;
    }
    if (this.airJumpsLeft > 0) {
      this.airJumpsLeft--;
      this.velocity.y = this.doubleJumpSpeed;
      this.events?.emit("traversal:jump", { kind: "double" });
      return true;
    }
    if (!this.gliding) {
      return this.enterGlide();
    }
    return false;
  }

  tryLedgeMantle(dirX, dirZ, sampleGround, isBlocked) {
    if (this.mantle.active || !sampleGround) return false;
    const len = Math.hypot(dirX, dirZ);
    if (len < 1e-4) return false;
    const nx = dirX / len;
    const nz = dirZ / len;
    const cur = this.position;

    for (const d of [0.85, 1.35]) {
      const px = cur.x + nx * d;
      const pz = cur.z + nz * d;
      const gy = sampleGround(px, cur.y + 2.35, pz, 2.35);
      const lift = gy - cur.y;
      if (lift >= 0.45 && lift <= 2.35) {
        const blocked = isBlocked ? isBlocked(px, gy + 0.12, pz, 0.34) : false;
        if (!blocked) {
          this.mantle.active = true;
          this.mantle.timer = 0;
          this.mantle.duration = clamp(0.18 + lift * 0.05, 0.18, 0.30);
          this.mantle.startPos.copy(cur);
          this.mantle.endPos.set(px, gy + 0.04, pz);
          this.gliding = false;
          this.glideDiving = false;
          this.onGround = false;
          this.velocity.set(0, 0, 0);
          this.mode = "mantle";
          this.events?.emit("traversal:mantle", { endPos: this.mantle.endPos.clone() });
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Advances traversal physics by `dt` seconds.
   * @param {number} dt
   * @param {{ forward?: number, strafe?: number, sprint?: boolean, dive?: boolean, pullUp?: boolean, camYaw?: number }} input
   * @param {{ sampleGround?: Function, resolveCapsule?: Function, isBlocked?: Function }} collision
   */
  step(dt, input = {}, collision = {}) {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const cur = this.position;
    const sampleGround = collision.sampleGround || (() => 0);
    const resolveCapsule = collision.resolveCapsule || (() => false);
    const isBlocked = collision.isBlocked || (() => false);
    const forward = input.forward ?? 0;
    const strafe = input.strafe ?? 0;
    const sprint = !!input.sprint;
    const camYaw = input.camYaw ?? 0;

    // 1. Grapple shoot & pull
    if (this.grapple.active) {
      const g = this.grapple;
      g.timer += safeDt;
      if (g.phase === "shoot") {
        this.mode = "grapple_shoot";
        if (g.timer >= this.grappleShootDuration) {
          g.phase = "pull";
          g.timer = 0;
          this.mode = "grapple_pull";
        }
      } else {
        this.mode = "grapple_pull";
        _delta.subVectors(g.target, cur);
        const dist = _delta.length();
        const stepDist = this.grapplePullSpeed * safeDt;
        if (dist <= Math.max(1.4, stepDist)) {
          if (g.boostQueued) {
            this.triggerBoost();
          } else {
            const hLen = Math.hypot(_delta.x, _delta.z) || 1;
            const landing = findSolidLandingNear(
              g.target.x, g.target.y, g.target.z,
              _delta.x / hLen, _delta.z / hLen,
              sampleGround, isBlocked,
            );
            cur.set(landing.x, landing.y, landing.z);
            g.active = false;
            g.phase = "none";
            this.onGround = true;
            this.coyoteTimer = 0.14;
            this.airJumpsLeft = 1;
            this.velocity.set(0, 0, 0);
            this.mode = "on_foot";
            this.events?.emit("traversal:grapple", { phase: "land", pos: cur.clone() });
          }
        } else {
          cur.addScaledVector(_delta.normalize(), stepDist);
          this.yaw = Math.atan2(_delta.x, _delta.z);
        }
      }
      return this.snapshot();
    }

    // 2. Aerodynamic Sky Gliding (UE 5.6.1 energy-conserving glide + dive-swoop; no fake jetpack climb)
    if (this.gliding) {
      this.mode = "glide";
      const diving = !!(input.dive);
      const pullUp = !!(input.pullUp ?? (forward < 0));
      const accelFwd = !!(forward > 0);
      this.glideDiving = diving;

      const steer = -strafe;
      const steerRate = this.glideSpeed > 14 ? 1.55 : 2.05;
      this.yaw += steer * steerRate * safeDt;
      this.glideBank = lerp(this.glideBank, steer * 0.55, Math.min(1, 7 * safeDt));

      if (diving) {
        // Real gravity-driven dive: steep downward acceleration builds kinetic airspeed
        this.glideSpeed = Math.min(26, this.glideSpeed + 14 * safeDt);
        this.velocity.y = lerp(this.velocity.y, -13.5, Math.min(1, 5.5 * safeDt));
        this.glidePitchVisual = lerp(this.glidePitchVisual, this.levelGlidePitch + 0.55, Math.min(1, 7 * safeDt));
      } else if (pullUp) {
        // Pull-up flares ONLY stored kinetic energy above stall speed (cannot climb forever from slow cruise!)
        const excess = Math.max(0, this.glideSpeed - 7.5);
        const flareLift = Math.min(11.0, excess * 0.85);
        const targetVy = flareLift > 0.4 ? flareLift : -2.6;
        this.velocity.y = lerp(this.velocity.y, targetVy, Math.min(1, 5.5 * safeDt));
        const bleed = flareLift > 0.4 ? (3.5 + flareLift * 0.55) : 3.0;
        this.glideSpeed = Math.max(4.5, this.glideSpeed - bleed * safeDt);
        this.glidePitchVisual = lerp(this.glidePitchVisual, this.levelGlidePitch - 0.46, Math.min(1, 7 * safeDt));
      } else {
        const cruiseTarget = sprint ? 16.0 : (accelFwd ? 12.0 : 7.5);
        const excess = Math.max(0, this.glideSpeed - cruiseTarget);
        const flareLift = Math.min(10.5, excess * 0.72);
        const naturalSink = sprint ? -1.45 : (accelFwd ? -2.0 : -2.6);
        const targetVy = naturalSink + flareLift;
        if (this.velocity.y > targetVy + 1.2) {
          this.velocity.y = Math.max(targetVy, this.velocity.y - 16.0 * safeDt);
        } else {
          this.velocity.y = lerp(this.velocity.y, targetVy, Math.min(1, 5.0 * safeDt));
        }
        if (excess > 0.2) {
          this.glideSpeed = Math.max(cruiseTarget, this.glideSpeed - (2.4 + Math.max(0, this.velocity.y) * 0.6) * safeDt);
        } else {
          this.glideSpeed = lerp(this.glideSpeed, cruiseTarget, Math.min(1, 3.0 * safeDt));
        }
        const pitchTarget = this.levelGlidePitch - Math.min(0.42, Math.max(0, this.velocity.y) * 0.045);
        this.glidePitchVisual = lerp(this.glidePitchVisual, pitchTarget, Math.min(1, 6.5 * safeDt));
      }

      this.velocity.x = Math.sin(this.yaw) * this.glideSpeed;
      this.velocity.z = Math.cos(this.yaw) * this.glideSpeed;
      cur.x += this.velocity.x * safeDt;
      cur.z += this.velocity.z * safeDt;

      if (resolveCapsule(cur, 0.65, 1.65, 0.44, 2, this.wallNormal)) {
        if (!this.tryLedgeMantle(Math.sin(this.yaw), Math.cos(this.yaw), sampleGround, isBlocked)) {
          this.glideSpeed = Math.max(9.0, this.glideSpeed * 0.78);
        }
      }
      cur.x = clamp(cur.x, -this.worldLimit, this.worldLimit);
      cur.z = clamp(cur.z, -this.worldLimit, this.worldLimit);
      cur.y = Math.min(this.maxAltitude, cur.y + this.velocity.y * safeDt);

      const gy = sampleGround(cur.x, cur.y, cur.z);
      if (cur.y <= gy + 0.14 && this.velocity.y <= 0.5) {
        cur.y = gy;
        this.velocity.y = 0;
        this.onGround = true;
        this.airJumpsLeft = 1;
        this.gliding = false;
        this.glideDiving = false;
        this.glideBank = 0;
        this.glidePitchVisual = 0;
        this.mode = "on_foot";
      }
      return this.snapshot();
    }

    // 3. Rooftop Ledge Mantle
    if (this.mantle.active) {
      this.mode = "mantle";
      const m = this.mantle;
      m.timer += safeDt;
      const t = Math.min(1, m.timer / m.duration);
      const ease = 1 - Math.pow(1 - t, 2.2);
      cur.x = lerp(m.startPos.x, m.endPos.x, ease);
      cur.z = lerp(m.startPos.z, m.endPos.z, ease);
      cur.y = lerp(m.startPos.y, m.endPos.y, Math.min(1, t * 1.25)) + Math.sin(t * Math.PI) * 0.28;
      if (t >= 1) {
        m.active = false;
        cur.copy(m.endPos);
        this.onGround = true;
        this.coyoteTimer = 0.14;
        this.airJumpsLeft = 1;
        this.velocity.y = 0;
        this.mode = "on_foot";
      }
      return this.snapshot();
    }

    // 4. On-Foot Walk / Sprint / Jump / Wall-Slide
    this.mode = "on_foot";
    this.glideBank = lerp(this.glideBank, 0, Math.min(1, 10 * safeDt));
    this.glidePitchVisual = lerp(this.glidePitchVisual, 0, Math.min(1, 10 * safeDt));
    if (this.coyoteTimer > 0) this.coyoteTimer = Math.max(0, this.coyoteTimer - safeDt);
    if (this.wallTouchTimer > 0) this.wallTouchTimer = Math.max(0, this.wallTouchTimer - safeDt);

    _moveDir.set(0, 0, 0);
    if (forward !== 0 || strafe !== 0) {
      const camFwdX = -Math.sin(camYaw);
      const camFwdZ = -Math.cos(camYaw);
      const camRightX = Math.cos(camYaw);
      const camRightZ = -Math.sin(camYaw);
      _moveDir.set(camFwdX * forward + camRightX * strafe, 0, camFwdZ * forward + camRightZ * strafe).normalize();
    }

    const maxSpeed = sprint ? this.sprintSpeed : this.walkSpeed;
    const accel = this.onGround ? 20 : 11;
    this.velocity.x = lerp(this.velocity.x, _moveDir.x * maxSpeed, Math.min(1, accel * safeDt));
    this.velocity.z = lerp(this.velocity.z, _moveDir.z * maxSpeed, Math.min(1, accel * safeDt));

    // Frame-rate-independent asymmetric gravity (variable jump-cut, subtle apex hang, crisp fall + terminal drag)
    const prevVy = this.velocity.y;
    let effGrav = this.gravity;
    if (prevVy > 0) {
      effGrav = input.jumpHeld === false ? this.jumpCutGravity : this.gravity;
      if (prevVy < 1.6) effGrav *= 0.86;
    } else {
      effGrav = this.fallGravity;
      if (prevVy > -1.6) effGrav *= 0.90;
    }
    const drag = prevVy < 0 ? (prevVy * prevVy) / (this.terminalVelocity * this.terminalVelocity) * effGrav : 0;
    const nextVy = Math.max(-this.terminalVelocity, prevVy - (effGrav - drag) * safeDt);
    this.velocity.y = nextVy;

    cur.x += this.velocity.x * safeDt;
    cur.z += this.velocity.z * safeDt;

    const hitWall = resolveCapsule(cur, 0.78, this.headHeight, 0.36, 3, this.wallNormal);
    if (hitWall && !this.onGround) {
      this.wallTouchTimer = 0.18;
      if (this.velocity.y < -6.5 && _moveDir.lengthSq() > 0.1) {
        this.velocity.y = lerp(this.velocity.y, -6.5, Math.min(1, 10 * safeDt));
      }
      if (this.velocity.y > -9.5) {
        const px = _moveDir.lengthSq() > 0.1 ? _moveDir.x : Math.sin(this.yaw);
        const pz = _moveDir.lengthSq() > 0.1 ? _moveDir.z : Math.cos(this.yaw);
        this.tryLedgeMantle(px, pz, sampleGround, isBlocked);
      }
    }

    cur.x = clamp(cur.x, -this.worldLimit, this.worldLimit);
    cur.z = clamp(cur.z, -this.worldLimit, this.worldLimit);

    if (!this.mantle.active) {
      const prevY = cur.y;
      const dy = (prevVy + this.velocity.y) * 0.5 * safeDt;
      cur.y += dy;

      // Ceiling collision when ascending so upward jumps bonk solid undersides instead of phasing through
      if (dy > 0 && collision.sampleCeiling) {
        const ceilY = collision.sampleCeiling(cur.x, prevY, cur.z, this.headHeight, dy + 0.5);
        if (Number.isFinite(ceilY) && cur.y + this.headHeight > ceilY) {
          cur.y = Math.max(prevY, ceilY - this.headHeight);
          this.velocity.y = Math.min(0, this.velocity.y);
        }
      }

      // Swept floor landing: generous step-up ONLY while grounded; airborne uses strict 0.10m so jumps never warp upward
      const stepAllowance = this.onGround ? 0.82 : 0.10;
      const gy = sampleGround(cur.x, Math.max(prevY, cur.y), cur.z, stepAllowance);
      const snapMargin = this.onGround ? 0.22 : 0.08;
      if (cur.y <= gy + snapMargin && this.velocity.y <= 0.1) {
        cur.y = this.onGround && gy > prevY ? lerp(prevY, gy, Math.min(1, 22 * safeDt)) : gy;
        this.velocity.y = 0;
        this.onGround = true;
        this.coyoteTimer = 0.14;
        this.airJumpsLeft = 1;
      } else {
        this.onGround = false;
      }
    }

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (horizSpeed > 0.25) {
      const desiredYaw = Math.atan2(this.velocity.x, this.velocity.z);
      this.yaw += wrapDeltaAngle(desiredYaw, this.yaw) * Math.min(1, 14 * safeDt);
    }

    return this.snapshot();
  }

  snapshot() {
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    return {
      mode: this.mode,
      position: this.position,
      velocity: this.velocity,
      yaw: this.yaw,
      horizSpeed,
      onGround: this.onGround,
      gliding: this.gliding,
      glideDiving: this.glideDiving,
      glideBank: this.glideBank,
      glidePitchVisual: this.glidePitchVisual,
      grappleActive: this.grapple.active,
      grapplePhase: this.grapple.phase,
      grappleShootFrac: this.grapple.active && this.grapple.phase === "shoot"
        ? Math.min(1, this.grapple.timer / this.grappleShootDuration)
        : (this.grapple.active ? 1 : 0),
    };
  }
}
