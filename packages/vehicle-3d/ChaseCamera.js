// Authentic Forza Horizon 5 Chase & First-Person Cockpit Camera System:
// - Modes: chaseNear, chaseFar, cockpit (first-person steering wheel + digital RPM shift bar + wiper), hood, orbit
// - Spring-damper G-force layers (CameraSettings.ini / CameraPhysics.xml)
// - Directional impact shake (side collision jolts, jump landing slam, gravel/offtrack high-frequency chatter)
import * as THREE from "three";

export const CAMERA_MODES = ["chaseNear", "chaseFar", "cockpit", "hood", "orbit"];

const _desiredPos = new THREE.Vector3();
const _desiredLook = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 1, 0);

export class ChaseCamera {
  constructor(camera, terrain, fh5CamConfig = null) {
    this.camera = camera;
    this.terrain = terrain;
    this.modeIndex = 0;

    // Load authentic FH5 CameraSettings.ini defaults (overridden if fh5CamConfig passed)
    this.followLow = fh5CamConfig?.followLow || {
      FOV: 48.5,
      MinFOV: 43.5,
      MaxFOV: 65.0,
      HeightMinAboveGround: 1.8,
      YRotSpringK: 4.5,
      YRotSpringD: 4.4,
      YRotCarDampScale: 0.67,
      HeightSpringK: 70.0,
      HeightSpringD: 1.0,
      HeightSpringKInAir: 20.0,
      HeightSlowBumpDamper: 1.5,
      HeightFastBumpDamper: 2.5,
      HeightFastBumpVelTreshold: 1.0,
      HeightSlowRebDamper: 1.5,
      HeightFastRebDamper: 1.0,
      HeightFastRebVelTreshold: 0.5,
    };
    this.followHigh = fh5CamConfig?.followHigh || {
      ...this.followLow,
      FOV: 58.0,
      HeightMinAboveGround: 2.08,
    };
    this.gLayers = fh5CamConfig?.physicsLayers || [];

    this.pos = new THREE.Vector3();
    this.lookAt = new THREE.Vector3();
    this.camYaw = 0;
    this.camYawVel = 0;
    this.camHeightOffset = 0;
    this.camHeightVel = 0;
    this.longGOffset = 0;
    this.longGVel = 0;
    this.orbitAngle = 0.55;
    this.shake = 0;
    this.dirShakeX = 0; // Local lateral jolt (+left / -right)
    this.dirShakeY = 0; // Local vertical jolt
    this.dirShakeZ = 0; // Local fore/aft jolt
    this.rumbleClock = 0;
    this.rainActive = false;
    this._wiperClock = 0;
    this.initialized = false;

    this.cockpitRig = null;
    this._cockpitDisposables = [];
    this._buildCockpitRig();
  }

  _buildCockpitRig() {
    const rig = new THREE.Group();
    rig.name = "3a_cockpit_rig";
    rig.visible = false;

    const dashMat = new THREE.MeshStandardMaterial({ color: 0x16181d, roughness: 0.72, metalness: 0.22 });
    const cageMat = new THREE.MeshStandardMaterial({ color: 0x242830, roughness: 0.42, metalness: 0.65 });
    const leatherMat = new THREE.MeshStandardMaterial({ color: 0x1d2026, roughness: 0.62, metalness: 0.12 });
    const spokeMat = new THREE.MeshStandardMaterial({ color: 0x8d94a0, roughness: 0.28, metalness: 0.85 });
    const markerMat = new THREE.MeshBasicMaterial({ color: 0xff3b14 });
    let dashCanvas = null;
    let dashCtx = null;
    let dashTex = null;
    if (typeof document !== "undefined") {
      dashCanvas = document.createElement("canvas");
      dashCanvas.width = 256;
      dashCanvas.height = 96;
      dashCtx = dashCanvas.getContext("2d");
      dashTex = new THREE.CanvasTexture(dashCanvas);
      dashTex.colorSpace = THREE.SRGBColorSpace;
      this._cockpitDisposables.push(dashTex);
    }
    const screenBgMat = new THREE.MeshBasicMaterial({
      color: dashTex ? 0xffffff : 0x090d14,
      map: dashTex || null,
    });

    // Lower rally dashboard cowl + carbon instrument binnacle
    const dashGeo = new THREE.BoxGeometry(1.55, 0.24, 0.48);
    const dash = new THREE.Mesh(dashGeo, dashMat);
    dash.position.set(0.18, -0.34, -0.62);

    const binnacleGeo = new THREE.BoxGeometry(0.36, 0.14, 0.16);
    const binnacle = new THREE.Mesh(binnacleGeo, dashMat);
    binnacle.position.set(0.0, -0.19, -0.54);

    // Digital MoTeC-style race cluster screen + 10-LED RPM shift bar
    const scrGeo = new THREE.PlaneGeometry(0.28, 0.095);
    const scr = new THREE.Mesh(scrGeo, screenBgMat);
    scr.position.set(0.0, -0.185, -0.458);

    const rpmLeds = [];
    const ledGeo = new THREE.PlaneGeometry(0.021, 0.018);
    for (let i = 0; i < 10; i++) {
      const colHex = i < 4 ? 0x22e568 : (i < 7 ? 0xffbe18 : 0xff1e38);
      const lm = new THREE.MeshBasicMaterial({ color: colHex, transparent: true, opacity: 0.15 });
      const led = new THREE.Mesh(ledGeo, lm);
      led.position.set(-0.112 + i * 0.025, -0.152, -0.456);
      rig.add(led);
      rpmLeds.push(lm);
      this._cockpitDisposables.push(lm);
    }

    // Dynamic RPM bar fill on the cluster
    const rpmBarMat = new THREE.MeshBasicMaterial({ color: 0x36e2ff });
    const rpmBarGeo = new THREE.PlaneGeometry(0.24, 0.024);
    const rpmBar = new THREE.Mesh(rpmBarGeo, rpmBarMat);
    rpmBar.position.set(0.0, -0.195, -0.456);

    // Trophy Truck Roll-Cage A-pillars framing the windshield
    const pillarGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.92, 8);
    const leftPillar = new THREE.Mesh(pillarGeo, cageMat);
    leftPillar.position.set(-0.56, 0.12, -0.58);
    leftPillar.rotation.set(0.42, 0, -0.22);
    const rightPillar = new THREE.Mesh(pillarGeo, cageMat);
    rightPillar.position.set(0.92, 0.12, -0.58);
    rightPillar.rotation.set(0.42, 0, 0.22);
    const topBarGeo = new THREE.CylinderGeometry(0.024, 0.024, 1.65, 8);
    topBarGeo.rotateZ(Math.PI / 2);
    const topBar = new THREE.Mesh(topBarGeo, cageMat);
    topBar.position.set(0.18, 0.44, -0.48);

    // Articulated Suede Rally Steering Wheel + Red 12-o'clock Center Stripe!
    const wheelPivot = new THREE.Group();
    wheelPivot.position.set(0.0, -0.205, -0.37);
    wheelPivot.rotation.x = 0.24;

    const rimGeo = new THREE.TorusGeometry(0.155, 0.021, 10, 28);
    const rim = new THREE.Mesh(rimGeo, leatherMat);
    const stripeGeo = new THREE.CylinderGeometry(0.023, 0.023, 0.032, 10);
    stripeGeo.rotateZ(Math.PI / 2);
    const stripe = new THREE.Mesh(stripeGeo, markerMat);
    stripe.position.set(0, 0.155, 0);

    const hubGeo = new THREE.CylinderGeometry(0.045, 0.048, 0.035, 12);
    hubGeo.rotateX(Math.PI / 2);
    const hub = new THREE.Mesh(hubGeo, spokeMat);
    const hSpokeGeo = new THREE.BoxGeometry(0.28, 0.028, 0.012);
    const hSpoke = new THREE.Mesh(hSpokeGeo, spokeMat);
    const vSpokeGeo = new THREE.BoxGeometry(0.030, 0.14, 0.012);
    const vSpoke = new THREE.Mesh(vSpokeGeo, spokeMat);
    vSpoke.position.set(0, -0.07, 0);
    wheelPivot.add(rim, stripe, hub, hSpoke, vSpoke);

    // Animated Windshield Wiper Blade (sweeps automatically when `rainActive` is true!)
    const wiperPivot = new THREE.Group();
    wiperPivot.position.set(0.16, -0.24, -0.60);
    const wiperArmGeo = new THREE.BoxGeometry(0.012, 0.44, 0.012);
    wiperArmGeo.translate(0, 0.22, 0);
    const wiperBlade = new THREE.Mesh(wiperArmGeo, cageMat);
    wiperPivot.add(wiperBlade);
    wiperPivot.rotation.z = 1.15;

    rig.add(dash, binnacle, scr, rpmBar, leftPillar, rightPillar, topBar, wheelPivot, wiperPivot);
    rig.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.userData.noGtao = true;
      }
    });

    this._cockpitDisposables.push(
      dashMat, cageMat, leatherMat, spokeMat, markerMat, screenBgMat, rpmBarMat,
      dashGeo, binnacleGeo, scrGeo, ledGeo, rpmBarGeo, pillarGeo, topBarGeo,
      rimGeo, stripeGeo, hubGeo, hSpokeGeo, vSpokeGeo, wiperArmGeo,
    );
    this.cockpitRig = {
      root: rig,
      wheelPivot,
      wiperPivot,
      rpmLeds,
      rpmBar,
      rpmBarMat,
      dashCanvas,
      dashCtx,
      dashTex,
      lastDashKey: "",
    };
    this.camera.add(rig);
  }

  get mode() {
    return CAMERA_MODES[this.modeIndex];
  }

  cycleMode() {
    this.modeIndex = (this.modeIndex + 1) % CAMERA_MODES.length;
    this._syncCockpitVisibility();
    return this.mode;
  }

  setMode(modeName) {
    const idx = CAMERA_MODES.indexOf(modeName);
    if (idx >= 0) {
      this.modeIndex = idx;
      this._syncCockpitVisibility();
    }
  }

  _syncCockpitVisibility() {
    if (this.cockpitRig) {
      this.cockpitRig.root.visible = this.mode === "cockpit";
    }
  }

  addShake(amount) {
    this.shake = Math.min(1.0, this.shake + amount);
  }

  /** Adds a directional camera impulse in vehicle-local space (e.g. side-swipe collision or landing slam). */
  addDirectionalShake(latX = 0, vertY = 0, longZ = 0) {
    this.dirShakeX = THREE.MathUtils.clamp(this.dirShakeX + latX, -0.65, 0.65);
    this.dirShakeY = THREE.MathUtils.clamp(this.dirShakeY + vertY, -0.65, 0.65);
    this.dirShakeZ = THREE.MathUtils.clamp(this.dirShakeZ + longZ, -0.65, 0.65);
    this.addShake(Math.min(0.65, Math.hypot(latX, vertY, longZ) * 0.85));
  }

  snap(vehicle) {
    this.camYaw = vehicle.yaw;
    this.camYawVel = 0;
    this.camHeightOffset = 0;
    this.camHeightVel = 0;
    this.longGOffset = 0;
    this.longGVel = 0;
    this.dirShakeX = 0;
    this.dirShakeY = 0;
    this.dirShakeZ = 0;
    const sy = Math.sin(vehicle.yaw);
    const cy = Math.cos(vehicle.yaw);
    this.pos.set(vehicle.position.x - sy * 6.8, vehicle.position.y + 2.35, vehicle.position.z - cy * 6.8);
    this.lookAt.set(vehicle.position.x + sy * 10, vehicle.position.y + 1.35, vehicle.position.z + cy * 10);
    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.lookAt);
    this.camera.fov = this.followLow.FOV ?? 48.5;
    this.camera.updateProjectionMatrix();
    this._syncCockpitVisibility();
    this.initialized = true;
  }

  update(vehicle, dt, mouseDelta = null, countdownRemaining = 0, lookBack = false) {
    if (!vehicle) return;
    if (!this.initialized) {
      this.snap(vehicle);
      return;
    }

    const h = Math.min(dt, 0.033);
    if (vehicle.lastLandingImpact > 0.12) {
      this.addDirectionalShake(0, -vehicle.lastLandingImpact * 0.42, 0);
    }
    this.shake = Math.max(0, this.shake - h * 2.5);
    const springDecay = Math.exp(-9.5 * h);
    this.dirShakeX *= springDecay;
    this.dirShakeY *= springDecay;
    this.dirShakeZ *= springDecay;

    const surfId = vehicle.surface?.id || "dirt";
    const roughMul = surfId === "gravel" ? 1.85 : (surfId === "offtrack" ? 2.25 : (surfId === "sand" ? 1.25 : 1.0));
    this.rumbleClock += h * (6.0 + vehicle.speedKmh * 0.12 * roughMul);

    const mode = this.mode;
    this._syncCockpitVisibility();

    // Hide driver helmet mesh while inside first-person cockpit so the camera never clips inside the visor!
    if (vehicle.driverMesh) {
      vehicle.driverMesh.visible = mode !== "cockpit";
    }

    // Cinematic pre-race grid sweep camera during 3-2-1 countdown, smoothly locking behind tail before GO!
    if (countdownRemaining > 0.55 && mode === "chaseNear") {
      const u = THREE.MathUtils.clamp((countdownRemaining - 0.55) / 2.45, 0, 1);
      const ease = u * u * (3 - 2 * u);
      const sweepAng = vehicle.yaw + Math.PI * 0.72 * ease;
      const dist = 6.3 + ease * 3.2;
      const height = 2.38 + ease * 0.85;
      _desiredPos.set(
        vehicle.position.x - Math.sin(sweepAng) * dist,
        vehicle.position.y + height,
        vehicle.position.z - Math.cos(sweepAng) * dist,
      );
      _desiredLook.set(
        vehicle.position.x + Math.sin(vehicle.yaw) * (12.0 - ease * 8.5),
        vehicle.position.y + 1.32,
        vehicle.position.z + Math.cos(vehicle.yaw) * (12.0 - ease * 8.5),
      );
      if (this.terrain) {
        const gy = this.terrain.sampleAt(_desiredPos.x, _desiredPos.z).y;
        if (_desiredPos.y < gy + 1.35) _desiredPos.y = gy + 1.35;
      }
      this.pos.lerp(_desiredPos, Math.min(1, 9.0 * h));
      this.lookAt.lerp(_desiredLook, Math.min(1, 11.0 * h));
      this.camera.up.set(0, 1, 0);
      this.camera.position.copy(this.pos);
      this.camera.lookAt(this.lookAt);
      return;
    }

    const cfg = mode === "chaseFar" ? this.followHigh : this.followLow;
    const speedFrac = Math.min(1, vehicle.speedKmh / 215);

    // 1. Authentic CameraSettings.ini YRotSpringK / YRotSpringD
    const surfSpringMul = vehicle.surface?.chaseCamSpringMultiplier ?? 0.8;
    const hSpd = Math.hypot(vehicle.velocity.x, vehicle.velocity.z);
    let targetYaw = vehicle.yaw;
    if (hSpd > 5.0 && vehicle.speed > 1.5) {
      const velYaw = Math.atan2(vehicle.velocity.x, vehicle.velocity.z);
      let slipDiff = velYaw - vehicle.yaw;
      while (slipDiff > Math.PI) slipDiff -= Math.PI * 2;
      while (slipDiff < -Math.PI) slipDiff += Math.PI * 2;
      // Follow 62% of the velocity vector during powerslides so the camera frames the car's broadside and upcoming apex!
      targetYaw = vehicle.yaw + slipDiff * 0.62;
    }

    let yawErr = targetYaw - this.camYaw;
    while (yawErr > Math.PI) yawErr -= Math.PI * 2;
    while (yawErr < -Math.PI) yawErr += Math.PI * 2;

    const kYaw = (cfg.YRotSpringK ?? 4.5) * 4.8 * surfSpringMul;
    const dYaw = (cfg.YRotSpringD ?? 4.4) * (cfg.YRotCarDampScale ?? 0.67) * 2.55;
    const yawAcc = yawErr * kYaw - this.camYawVel * dYaw;
    this.camYawVel = THREE.MathUtils.clamp(this.camYawVel + yawAcc * h, -(cfg.YRotMaxSpeed ?? 2.0) * 2.5, (cfg.YRotMaxSpeed ?? 2.0) * 2.5);
    this.camYaw += this.camYawVel * h;

    // 2. Longitudinal G spring-damper layer
    const gTarget = THREE.MathUtils.clamp(vehicle.longG ?? 0, -1.0, 1.0) * 0.88;
    const gAcc = (gTarget - this.longGOffset) * 14.0 - this.longGVel * 5.2;
    this.longGVel += gAcc * h;
    this.longGOffset = THREE.MathUtils.clamp(this.longGOffset + this.longGVel * h, -0.75, 1.15);

    // 3. Height spring-damper layer
    const inAir = vehicle.groundedCount === 0;
    const hK = inAir ? (cfg.HeightSpringKInAir ?? 20.0) : (cfg.HeightSpringK ?? 70.0);
    const velY = vehicle.velocity.y;
    const bumpDamp = Math.abs(velY) > (cfg.HeightFastBumpVelTreshold ?? 1.0)
      ? (cfg.HeightFastBumpDamper ?? 2.5)
      : (cfg.HeightSlowBumpDamper ?? 1.5);
    const rebDamp = Math.abs(velY) > (cfg.HeightFastRebVelTreshold ?? 0.5)
      ? (cfg.HeightFastRebDamper ?? 1.0)
      : (cfg.HeightSlowRebDamper ?? 1.5);
    const hD = (this.camHeightVel < 0 ? bumpDamp : rebDamp) * 5.5;
    const targetHeightLag = THREE.MathUtils.clamp(-velY * 0.045, -0.65, 0.65);
    const hAcc = (targetHeightLag - this.camHeightOffset) * (hK * 0.45) - this.camHeightVel * hD;
    this.camHeightVel += hAcc * h;
    this.camHeightOffset = THREE.MathUtils.clamp(this.camHeightOffset + this.camHeightVel * h, -0.85, 0.85);

    const sy = Math.sin(this.camYaw);
    const cy = Math.cos(this.camYaw);
    const vsy = Math.sin(vehicle.yaw);
    const vcy = Math.cos(vehicle.yaw);
    const vrx = vcy;   // vehicle local +X (left)
    const vrz = -vsy;

    const desiredPos = _desiredPos;
    const desiredLook = _desiredLook;
    const baseFov = cfg.FOV ?? 48.5;
    const maxFov = cfg.MaxFOV ?? 65.0;
    let targetFov = baseFov + (maxFov - baseFov) * Math.pow(speedFrac, 1.15) * 0.72;

    const camRx = cy;
    const camRz = -sy;
    const driftShift = THREE.MathUtils.clamp(-(vehicle.driftAngle || 0) * 0.85, -0.55, 0.55);
    const chaseBank = THREE.MathUtils.clamp((vehicle.latG || 0) * 0.022, -0.032, 0.032);

    if (lookBack && mode !== "orbit") {
      // Instant Horizon rear-view mirror snap (hold B / Circle): look directly behind the truck!
      this.camera.up.set(0, 1, 0);
      const distFwd = mode === "cockpit" || mode === "hood" ? -0.4 : 6.4;
      const hLook = mode === "cockpit" ? 1.62 : 2.32;
      desiredPos.set(
        vehicle.position.x + vsy * distFwd,
        vehicle.position.y + hLook,
        vehicle.position.z + vcy * distFwd,
      );
      desiredLook.set(
        vehicle.position.x - vsy * 20.0,
        vehicle.position.y + 1.25,
        vehicle.position.z - vcy * 20.0,
      );
      if (this.cockpitRig) this.cockpitRig.root.visible = false;
      this.camera.position.copy(desiredPos);
      this.camera.lookAt(desiredLook);
      return;
    }

    if (mode === "chaseNear") {
      this.camera.up.set(camRx * chaseBank, 1, camRz * chaseBank).normalize();
      const dist = 6.25 + this.longGOffset + speedFrac * 0.72;
      const height = (cfg.HeightMinAboveGround ?? 1.8) + 0.56 + this.camHeightOffset;
      desiredPos.set(
        vehicle.position.x - sy * dist + camRx * driftShift,
        vehicle.position.y + height,
        vehicle.position.z - cy * dist + camRz * driftShift,
      );
      desiredLook.set(
        vehicle.position.x + sy * 12.5 + camRx * (vehicle.steerAngle * 2.8 - driftShift * 0.6),
        vehicle.position.y + 1.32,
        vehicle.position.z + cy * 12.5 + camRz * (vehicle.steerAngle * 2.8 - driftShift * 0.6),
      );
    } else if (mode === "chaseFar") {
      this.camera.up.set(camRx * chaseBank * 0.8, 1, camRz * chaseBank * 0.8).normalize();
      const dist = 8.35 + this.longGOffset * 1.15 + speedFrac * 0.92;
      const height = (cfg.HeightMinAboveGround ?? 2.08) + 0.92 + this.camHeightOffset;
      desiredPos.set(
        vehicle.position.x - sy * dist + camRx * driftShift * 1.2,
        vehicle.position.y + height,
        vehicle.position.z - cy * dist + camRz * driftShift * 1.2,
      );
      desiredLook.set(
        vehicle.position.x + sy * 15.5 + camRx * (vehicle.steerAngle * 3.2 - driftShift * 0.7),
        vehicle.position.y + 1.48,
        vehicle.position.z + cy * 15.5 + camRz * (vehicle.steerAngle * 3.2 - driftShift * 0.7),
      );
    } else if (mode === "cockpit") {
      // First-person driver helmet eye position with G-force head nod, roll tilt, REAL steeringWheel locator & live MoTeC display!
      const seatLoc = vehicle.fh5?.locators?.carLocator_seatCamLF;
      const wheelLoc = vehicle.fh5?.locators?.carLocator_steeringWheel;
      const sxLocal = seatLoc ? seatLoc[0] : 0.38;
      const syLocal = seatLoc ? seatLoc[1] + vehicle.wheelRadius + 0.04 : 1.56;
      const szLocal = seatLoc ? seatLoc[2] + 0.04 : 0.02;
      if (this.cockpitRig && wheelLoc && seatLoc) {
        const relWx = THREE.MathUtils.clamp(-(wheelLoc[0] - seatLoc[0]), -0.14, 0.14);
        const relWy = THREE.MathUtils.clamp((wheelLoc[1] - seatLoc[1]) - 0.02, -0.30, -0.14);
        const relWz = -THREE.MathUtils.clamp((wheelLoc[2] - seatLoc[2]), 0.32, 0.52);
        this.cockpitRig.wheelPivot.position.set(relWx, relWy, relWz);
      }
      const headGShiftZ = THREE.MathUtils.clamp(-vehicle.longG * 0.06, -0.08, 0.08);
      const headGShiftX = THREE.MathUtils.clamp(-vehicle.latG * 0.05, -0.07, 0.07);

      desiredPos.set(
        vehicle.position.x + vrx * (sxLocal + headGShiftX) + vsy * (szLocal + headGShiftZ),
        vehicle.position.y + syLocal + this.camHeightOffset * 0.18,
        vehicle.position.z + vrz * (sxLocal + headGShiftX) + vcy * (szLocal + headGShiftZ),
      );
      const apexLookYaw = vehicle.yaw + vehicle.steerAngle * 0.32;
      desiredLook.set(
        desiredPos.x + Math.sin(apexLookYaw) * 26,
        desiredPos.y - 0.35 - Math.sin(vehicle.pitch) * 24,
        desiredPos.z + Math.cos(apexLookYaw) * 26,
      );
      // Roll camera horizon subtly with chassis suspension roll!
      const rollBank = vehicle.roll * 0.65;
      _upVec.set(vrx * Math.sin(rollBank), Math.cos(rollBank), vrz * Math.sin(rollBank)).normalize();
      this.camera.up.copy(_upVec);
      targetFov = 61 + speedFrac * 9;

      this._updateCockpitInstruments(vehicle, h);
    } else if (mode === "hood") {
      this.camera.up.set(0, 1, 0);
      const hoodLoc = vehicle.fh5?.locators?.carLocator_hood;
      const hz = hoodLoc ? hoodLoc[2] - 0.55 : 0.72;
      const hy = hoodLoc ? hoodLoc[1] + vehicle.wheelRadius + 0.38 : 1.72;
      desiredPos.set(vehicle.position.x + vsy * hz, vehicle.position.y + hy, vehicle.position.z + vcy * hz);
      desiredLook.set(
        vehicle.position.x + vsy * 28,
        vehicle.position.y + hy - 0.15 - Math.sin(vehicle.pitch) * 14,
        vehicle.position.z + vcy * 28,
      );
      targetFov = 58 + speedFrac * 10;
    } else {
      this.camera.up.set(0, 1, 0);
      this.orbitAngle += mouseDelta && (mouseDelta.dx || 0) !== 0 ? -mouseDelta.dx * 0.005 : h * 0.42;
      const r = 7.4;
      desiredPos.set(
        vehicle.position.x + Math.sin(this.orbitAngle) * r,
        vehicle.position.y + 2.4,
        vehicle.position.z + Math.cos(this.orbitAngle) * r,
      );
      desiredLook.set(vehicle.position.x, vehicle.position.y + 1.1, vehicle.position.z);
      targetFov = 48.5;
    }

    // Terrain collision guard matching FollowLowCam.HeightMinAboveGround
    if (this.terrain && mode !== "hood" && mode !== "cockpit") {
      const groundAtCam = this.terrain.sampleAt(desiredPos.x, desiredPos.z).y;
      const minCamY = groundAtCam + 1.35;
      if (desiredPos.y < minCamY) desiredPos.y = minCamY;
    }

    const lockRigid = mode === "hood" || mode === "cockpit";
    const posLerp = lockRigid ? 1.0 : Math.min(1, 14.0 * h);
    const lookLerp = lockRigid ? 1.0 : Math.min(1, 16.0 * h);
    this.pos.lerp(desiredPos, posLerp);
    this.lookAt.lerp(desiredLook, lookLerp);

    // Directional gravel/offtrack chatter + landing slam + lateral collision jolt!
    const rumbleAmp = vehicle.groundedCount > 0 ? (vehicle.surface?.rumble ?? 0.006) * 11.5 * roughMul * speedFrac : 0;
    const impactAmp = this.shake * 0.20;
    const vibLat = Math.sin(this.rumbleClock * 17.3) * (rumbleAmp * 0.65 + impactAmp * 0.35) + this.dirShakeX;
    const vibVert = Math.sin(this.rumbleClock * 23.7) * (rumbleAmp + impactAmp) + this.dirShakeY;
    const vibLong = this.dirShakeZ;

    const worldShakeX = vrx * vibLat + vsy * vibLong;
    const worldShakeZ = vrz * vibLat + vcy * vibLong;
    const cockpitScale = mode === "cockpit" ? 0.38 : 1.0;

    this.camera.position.set(
      this.pos.x + worldShakeX * cockpitScale,
      this.pos.y + vibVert * cockpitScale,
      this.pos.z + worldShakeZ * cockpitScale,
    );
    this.camera.lookAt(this.lookAt);

    if (Math.abs(this.camera.fov - targetFov) > 0.04) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, 7.0 * h);
      this.camera.updateProjectionMatrix();
    }
  }

  _updateCockpitInstruments(vehicle, dt) {
    if (!this.cockpitRig) return;
    const rig = this.cockpitRig;
    // Rotate rally steering wheel (up to ~115° visual lock with subtle gravel feedback chatter)
    const wheelChatter = vehicle.groundedCount > 0 ? Math.sin(this.rumbleClock * 29.0) * 0.025 * Math.min(1, vehicle.speedKmh / 140) : 0;
    rig.wheelPivot.rotation.z = -vehicle.steerAngle * 2.65 + wheelChatter;

    // Update 10-LED shift light array + live RPM bar
    const rpmFrac = THREE.MathUtils.clamp(
      (vehicle.rpm - vehicle.idleRpm) / Math.max(1000, (vehicle.redlineRpm || 6500) - vehicle.idleRpm),
      0,
      1,
    );
    const blinkRedline = rpmFrac > 0.96 && Math.sin(this.rumbleClock * 18.0) > 0;
    for (let i = 0; i < rig.rpmLeds.length; i++) {
      const thresh = (i + 1) / rig.rpmLeds.length;
      rig.rpmLeds[i].opacity = blinkRedline ? 1.0 : (rpmFrac >= thresh ? 0.95 : 0.14);
    }
    rig.rpmBar.scale.x = Math.max(0.04, rpmFrac);
    rig.rpmBar.position.x = -0.12 * (1 - rig.rpmBar.scale.x);
    rig.rpmBarMat.color.setHex(rpmFrac > 0.88 ? 0xff2644 : (rpmFrac > 0.65 ? 0xffbe18 : 0x36e2ff));

    // Repaint digital MoTeC LCD readout ONLY when integer speed or gear changes (zero texture churn!)
    if (rig.dashCtx && rig.dashTex) {
      const kmhInt = Math.round(vehicle.speedKmh || 0);
      const gearTxt = vehicle.reversing ? "R" : String(vehicle.gear || 1);
      const rpmHundreds = Math.round((vehicle.rpm || 1000) / 100) * 100;
      const key = `${kmhInt}|${gearTxt}|${rpmHundreds}`;
      if (rig.lastDashKey !== key) {
        rig.lastDashKey = key;
        const ctx = rig.dashCtx;
        ctx.fillStyle = "#080c13";
        ctx.fillRect(0, 0, 256, 96);
        ctx.strokeStyle = "rgba(70,220,255,0.28)";
        ctx.lineWidth = 2;
        ctx.strokeRect(3, 3, 250, 90);

        // Center large Gear numeral
        ctx.fillStyle = rpmFrac > 0.92 ? "#ff2a4b" : "#ffde39";
        ctx.font = "900 56px 'Bahnschrift', 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(gearTxt, 52, 52);

        // Right digital KM/H speed
        ctx.fillStyle = "#f4f8ff";
        ctx.font = "800 44px 'Bahnschrift', 'Segoe UI', sans-serif";
        ctx.textAlign = "right";
        ctx.fillText(String(kmhInt).padStart(3, " "), 212, 46);

        ctx.fillStyle = "#6ad8ff";
        ctx.font = "700 13px sans-serif";
        ctx.fillText("KM/H", 246, 36);
        ctx.fillStyle = "rgba(255,255,255,0.55)";
        ctx.fillText(`${rpmHundreds}`, 246, 62);
        rig.dashTex.needsUpdate = true;
      }
    }

    // Sweep windshield wiper blade smoothly back & forth in rainshower weather!
    if (this.rainActive || vehicle.surface?.id === "water") {
      this._wiperClock += dt * 4.4;
      const sweep = (Math.sin(this._wiperClock) * 0.5 + 0.5);
      rig.wiperPivot.rotation.z = 1.12 - sweep * 1.95;
    } else {
      rig.wiperPivot.rotation.z += (1.18 - rig.wiperPivot.rotation.z) * Math.min(1, 6.0 * dt);
    }
  }

  dispose() {
    if (this.cockpitRig) {
      this.camera.remove(this.cockpitRig.root);
      this.cockpitRig = null;
    }
    for (const d of this._cockpitDisposables) {
      d?.dispose?.();
    }
    this._cockpitDisposables.length = 0;
  }
}
