// Authentic Forza Horizon 5 (ForzaTech) 4-Wheel Vehicle Dynamics Engine:
// Driven directly by extracted assets/fh5_physics_db.json:
// - Real Data_Car mass, weightDistribution, wheelbase, aero drag & downforce
// - Real List_TorqueCurve (81-point RPM torque curve) * GameTorqueScale
// - Real List_UpgradeDrivetrainTransmission (exact gear ratios, final drive, shift time)
// - Real List_UpgradeDrivetrainDifferential (AWD/RWD torque split & LSD locking)
// - Real List_SpringDamperPhysics (front/rear spring rates + asymmetric bump/rebound damping)
// - Real List_TireCompound + List_TireFrictionMultiCurve evaluated per-wheel (4-wheel slip angle/ratio)
// - Real surfaceTypes.xml surface frictionScale, rearGripMultiplier, handbrakeGripMultiplier, offroadDryPeakSA
// - Real List_SteeringSettings speed-sensitive G-limit steering + automatic Forza drift countersteer range
// - Real PhysicsSettings.ini Stability Management (StabilityManageSpeed) & Traction Control (TCSTargetNormSlipRatio)
// - Real Locators.xml taillight / exhaust / driver seat positioning + real FH5 Rally Helmet driver!
import * as THREE from "three";

const UP = new THREE.Vector3(0, 1, 0);
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const GRAVITY = 9.80665;
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _nrm = new THREE.Vector3();
const _qYaw = new THREE.Quaternion();
const _qPitch = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _qAlign = new THREE.Quaternion();

let _sharedShadowTex = null;
let _sharedBrakeTex = null;
let _sharedHeadBeamTex = null;

function getContactShadowTexture() {
  if (_sharedShadowTex || typeof document === "undefined") return _sharedShadowTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 128, 256);
  ctx.save();
  ctx.translate(64, 128);
  ctx.scale(1.0, 1.95);
  const g = ctx.createRadialGradient(0, 0, 12, 0, 0, 56);
  g.addColorStop(0.0, "rgba(12, 7, 4, 0.82)");
  g.addColorStop(0.52, "rgba(16, 10, 6, 0.62)");
  g.addColorStop(0.78, "rgba(22, 14, 9, 0.24)");
  g.addColorStop(1.0, "rgba(22, 14, 9, 0.0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, 56, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  _sharedShadowTex = new THREE.CanvasTexture(c);
  _sharedShadowTex.needsUpdate = true;
  return _sharedShadowTex;
}

function getBrakeGlowTexture() {
  if (_sharedBrakeTex || typeof document === "undefined") return _sharedBrakeTex;
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0.0, "rgba(255, 190, 175, 1.0)");
  g.addColorStop(0.28, "rgba(255, 36, 28, 0.85)");
  g.addColorStop(0.65, "rgba(220, 12, 18, 0.25)");
  g.addColorStop(1.0, "rgba(180, 0, 10, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  _sharedBrakeTex = new THREE.CanvasTexture(c);
  _sharedBrakeTex.needsUpdate = true;
  return _sharedBrakeTex;
}

function getHeadlightBeamTexture() {
  if (_sharedHeadBeamTex || typeof document === "undefined") return _sharedHeadBeamTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 128, 256);
  // Forward cone gradient: bright near bumper (y=256), fanning and fading out 18m ahead (y=0)
  const vGrad = ctx.createLinearGradient(0, 256, 0, 0);
  vGrad.addColorStop(0.0, "rgba(255, 248, 224, 0.92)");
  vGrad.addColorStop(0.28, "rgba(255, 244, 210, 0.58)");
  vGrad.addColorStop(0.68, "rgba(255, 238, 195, 0.18)");
  vGrad.addColorStop(1.0, "rgba(255, 238, 195, 0.0)");
  ctx.fillStyle = vGrad;
  ctx.beginPath();
  ctx.moveTo(46, 256);
  ctx.lineTo(82, 256);
  ctx.lineTo(124, 0);
  ctx.lineTo(4, 0);
  ctx.closePath();
  ctx.fill();
  // Soft radial edge feather
  ctx.globalCompositeOperation = "destination-in";
  const hMask = ctx.createLinearGradient(0, 0, 128, 0);
  hMask.addColorStop(0.0, "rgba(255,255,255,0)");
  hMask.addColorStop(0.22, "rgba(255,255,255,1)");
  hMask.addColorStop(0.78, "rgba(255,255,255,1)");
  hMask.addColorStop(1.0, "rgba(255,255,255,0)");
  ctx.fillStyle = hMask;
  ctx.fillRect(0, 0, 128, 256);
  _sharedHeadBeamTex = new THREE.CanvasTexture(c);
  _sharedHeadBeamTex.needsUpdate = true;
  return _sharedHeadBeamTex;
}

function sampleCurve(arr, t01) {
  if (!arr || arr.length === 0) return 1.0;
  const clamped = Math.max(0, Math.min(1, t01));
  const f = clamped * (arr.length - 1);
  const i0 = Math.floor(f);
  const i1 = Math.min(arr.length - 1, i0 + 1);
  return arr[i0] + (arr[i1] - arr[i0]) * (f - i0);
}

export class VehiclePhysics {
  constructor(terrain, spec = {}) {
    this.terrain = terrain;
    this.id = spec.id || "vehicle";
    this.name = spec.name || "Offroad Racer";
    this.fh5 = spec.fh5 || null; // Real extracted row from assets/fh5_physics_db.json
    this.physicsSettings = spec.physicsSettings || {
      StabilityManageSpeed: 30.0,
      TCSTargetNormSlipRatio: 0.8,
      SkidGraphicsFricCircleMin: 0.95,
    };

    // 1. Mass, Weight Distribution & Inertia directly from Data_Car!
    this.mass = this.fh5?.massKg ?? spec.massKg ?? 2400;
    this.weightDist = this.fh5?.weightDistribution ?? 0.50; // Front weight fraction
    this.dimensions = spec.dimensions || { width: 2.2, height: 2.3, length: 5.3 };
    // Yaw moment of inertia Izz = m * (L^2 + W^2) / 12 * 0.72 (realistic truck mass concentration)
    const L = this.dimensions.length || 5.2;
    const W = this.dimensions.width || 2.1;
    this.yawInertia = this.mass * (L * L + W * W) / 12 * 0.68;

    // 2. Real Engine Torque Curve & RPM limits from Data_Engine + List_TorqueCurve!
    const eng = this.fh5?.engine || {};
    this.idleRpm = Math.max(850, (eng.stallRpm ?? 800) * 1.18);
    this.redlineRpm = eng.redlineRpm ?? 6500;
    this.maxRpm = Math.max(this.redlineRpm + 350, eng.maxRpm ?? this.redlineRpm + 500);
    this.peakTorqueNm = (eng.graphMaxTorqueNm ?? 1000) * (eng.gameTorqueScale ?? 0.90);
    this.rawTorqueCurve = eng.torqueCurve && eng.torqueCurve.length > 4 ? eng.torqueCurve : [0.65, 0.85, 0.96, 1.0, 0.94, 0.84];
    const maxCurveVal = Math.max(0.001, ...this.rawTorqueCurve);
    this.normTorqueCurve = this.rawTorqueCurve.map((v) => v / maxCurveVal);
    this.engineBrakeTorque = Math.min(240, (eng.zeroThrottleTorqueScale ?? 100) * 1.6);

    // 3. Real Transmission Gear Ratios & Final Drive from List_UpgradeDrivetrainTransmission!
    const tr = this.fh5?.transmission || {};
    this.gearRatios = tr.gearRatios && tr.gearRatios.length >= 3
      ? tr.gearRatios.slice()
      : [4.2, 2.8, 2.0, 1.5, 1.15, 0.88, 0.72];
    this.reverseGearRatio = tr.reverseGearRatio ?? -3.8;
    this.finalDriveRatio = tr.finalDriveRatio ?? 4.10;
    this.numGears = this.gearRatios.length;
    this.gearShiftTime = Math.max(0.04, tr.gearShiftTime ?? 0.08);
    this.shiftTimer = 0;

    // 4. Real Differential & AWD/RWD Torque Split from List_UpgradeDrivetrainDifferential + Data_Car.DriveTypeID!
    const diff = this.fh5?.differential || {};
    const driveTypeId = this.fh5?.driveTypeId ?? 3; // 3 = AWD, 2 = RWD, 1 = FWD in ForzaTech
    this.isAwd = driveTypeId === 3;
    this.rearTorqueSplit = this.isAwd ? THREE.MathUtils.clamp(diff.rearTorqueSplit ?? 0.55, 0.35, 0.85) : 1.0;

    // 5. Real Aero Drag & Downforce from Data_Car!
    const aero = this.fh5?.aero || {};
    this.aeroDragCoeff = (aero.longitudinalDrag ?? 620) * (aero.gameDragScale ?? 1.0) * 0.00072;
    this.aeroDownforceCoeff = Math.abs((aero.downforceFront ?? -30) + (aero.downforceRear ?? -20)) * 0.005;

    // 6. Real Suspension Springs & Asymmetric Bump/Rebound Dampers from List_SpringDamperPhysics!
    const suspF = this.fh5?.suspension?.front || {};
    const suspR = this.fh5?.suspension?.rear || {};
    this.wheelRadius = this.fh5?.tireRadiusM ?? spec.wheelRadius ?? 0.468;
    this.suspensionRestF = suspF.rideHeight ?? 0.45;
    this.suspensionRestR = suspR.rideHeight ?? 0.45;
    this.suspensionTravel = Math.max(0.45, ((suspF.maxCompress ?? 0.26) + (suspF.rideHeight ?? 0.45)) * 0.92);
    this.springFreqHz = THREE.MathUtils.clamp(Math.sqrt((suspF.springRate ?? 16) * 0.22), 1.45, 2.35);
    this.bumpDampRatio = THREE.MathUtils.clamp((suspF.bumpDamper ?? 2.0) / Math.max(1.0, (suspF.reboundDamper ?? 6.0)), 0.28, 0.62);

    // 7. Real Steering Settings from List_SteeringSettings + List_UpgradeSpringDamper!
    const st = this.fh5?.steering || {};
    this.steerMaxRad = THREE.MathUtils.degToRad(st.maxAngleDeg ?? 42.0);
    this.steerFilteredMaxRad = THREE.MathUtils.degToRad(st.maxAngleFilteredDeg ?? 31.0);
    this.steerMinHighSpeedRad = THREE.MathUtils.degToRad(Math.max(7.5, st.speedSensitiveMinMaxAngle ?? 7.5));
    this.steerMaxGees = st.speedSensitiveMaxGees ?? 1.15;
    // Snappy rally steering rack rates so keyboard turn-in & countersteer feel crisp and immediate (zero 0.5s lag!)
    this.steerTurnRateRad = THREE.MathUtils.degToRad(Math.max(175.0, st.maxAngVelTurning ?? 175.0));
    this.steerStraightenRateRad = THREE.MathUtils.degToRad(Math.max(255.0, st.maxAngVelStraighten ?? 255.0));
    this.steerCountersteerRateRad = THREE.MathUtils.degToRad(Math.max(320.0, st.angVelCountersteer ?? 320.0));

    // 8. Real Tire Compound & Friction Curve from List_TireCompound + List_TireFrictionMultiCurve!
    const tire = this.fh5?.tire || {};
    const rawLatOffroad = tire.latScaleOffroad !== undefined
      ? THREE.MathUtils.clamp(tire.latScaleOffroad * 0.84, 1.15, 1.52)
      : (tire.latFrictionScaleOffroad ?? 1.18);
    this.tireLatScaleOffroad = rawLatOffroad;
    this.tireLongAccelOffroad = tire.longAccelScaleOffroad !== undefined
      ? THREE.MathUtils.clamp(tire.longAccelScaleOffroad * 0.78, 1.05, 1.36)
      : 1.12;
    this.tireLongBrakeOffroad = tire.longBrakeScaleOffroad !== undefined
      ? THREE.MathUtils.clamp(tire.longBrakeScaleOffroad * 0.76, 1.02, 1.30)
      : 1.06;
    const realOffroadCurve = tire.lateralCurveOffroad?.curve0?.values;
    this.tireLatCurve = realOffroadCurve && realOffroadCurve.length >= 8
      ? realOffroadCurve
      : (tire.latCurve && tire.latCurve.length >= 4 ? tire.latCurve : [0.0, 0.62, 0.94, 1.0, 0.99, 0.96, 0.93, 0.91, 0.90]);
    this.hasFullOffroadCurve = !!(realOffroadCurve && realOffroadCurve.length >= 8);
    this.tireMaxSlipRad = tire.lateralCurveOffroad?.maxSlip
      ? THREE.MathUtils.degToRad(tire.lateralCurveOffroad.maxSlip)
      : Math.max(0.24, tire.latMaxSlip ?? 0.34);
    // Real braking deceleration derived directly from Data_Car.SimBrakeDistance60MPH (v^2 / 2d)!
    const brake60m = this.fh5?.brakeDistance60MphM ?? 39.0;
    const v60 = 26.8224; // 60 mph in m/s
    this.maxBrakeDecel = THREE.MathUtils.clamp((v60 * v60) / (2 * Math.max(24, brake60m)) * 1.22, 9.6, 14.2);

    // Compute theoretical realistic top speed (m/s) from real top gear & redline for AI/HUD reference!
    const topGear = this.gearRatios[this.numGears - 1];
    this.maxSpeed = Math.min(72.0, ((this.redlineRpm * 2 * Math.PI) / 60 / (topGear * this.finalDriveRatio)) * this.wheelRadius);
    this.collisionRadius = spec.collisionRadius ?? 1.55;

    // 9. Exact 4-wheel hub coordinates from vehicle's own *_skeleton.modelbin!
    const wp = spec.wheelPositions || {
      FL: [1.0, 0.468, 1.47],
      FR: [-1.0, 0.468, 1.47],
      RL: [1.0, 0.468, -1.47],
      RR: [-1.0, 0.468, -1.47],
    };
    this.wheels = [
      { key: "FL", local: new THREE.Vector3(...wp.FL), steer: true, driven: this.isAwd, front: true, compression: 0, spin: 0, grounded: true, worldPos: new THREE.Vector3(), surface: null, slipRatio: 0, slipAngle: 0 },
      { key: "FR", local: new THREE.Vector3(...wp.FR), steer: true, driven: this.isAwd, front: true, compression: 0, spin: 0, grounded: true, worldPos: new THREE.Vector3(), surface: null, slipRatio: 0, slipAngle: 0 },
      { key: "RL", local: new THREE.Vector3(...wp.RL), steer: false, driven: true, front: false, compression: 0, spin: 0, grounded: true, worldPos: new THREE.Vector3(), surface: null, slipRatio: 0, slipAngle: 0 },
      { key: "RR", local: new THREE.Vector3(...wp.RR), steer: false, driven: true, front: false, compression: 0, spin: 0, grounded: true, worldPos: new THREE.Vector3(), surface: null, slipRatio: 0, slipAngle: 0 },
    ];
    this.wheelbase = Math.max(2.2, Math.abs(wp.FL[2] - wp.RL[2]));

    // Rigid-body dynamic state
    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.prevVelocity = new THREE.Vector3();
    this.longG = 0; // Longitudinal G-force fed directly into real FH5 CameraPhysics.xml!
    this.latG = 0;  // Lateral G-force fed directly into real FH5 CameraPhysics.xml!
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;
    this.yawRate = 0;
    this.pitchRate = 0;
    this.rollRate = 0;
    this.steerAngle = 0;
    this.steerInput = 0;
    this._digitalSteerFiltered = 0;
    this._steerHoldTime = 0;
    this.throttleInput = 0;
    this.brakeInput = 0;
    this.driftAngle = 0;

    // Drivetrain & telemetry state
    this.speed = 0;
    this.speedKmh = 0;
    this.lateralSpeed = 0;
    this.slipRatio = 0;
    this.rpm = this.idleRpm;
    this.gear = 1;
    this.justShifted = false;
    this.braking = false;
    this.handbraking = false;
    this.boosting = false; // No fake nitro in authentic FH5!
    this.groundedCount = 4;
    this.airTime = 0;
    this.lastLandingImpact = 0;
    this.surface = null;

    // Visuals
    this.root = null;
    this.bodyNode = null;
    this.wheelNodes = {};
    this.caliperNodes = {};
    this.taillightMats = [];
    this.headlightMats = [];
    this.rotorMats = [];
    this.brakeSprites = [];
    this.paintMats = [];
    this.shadowMesh = null;
    this.driverMesh = null;
    this.dirtiness = 0.14;
    this.dirtUniform = { value: 0.14 };
    this.bodyDamage = 0;
    this.damageUniform = { value: 0 };
    this.brakeDiscTemp = 0;
    this.headlightsOn = false;
    this.headlightSprites = [];
    this.beamMesh = null;
    this.weatherGripScale = 1.0;
    this.lastWallHitSpeed = 0;
    this.reversing = false;
    this.justBackfired = false;
    this._prevThrottleForBackfire = 0;
    this._backfireCooldown = 0;
    this.quat = new THREE.Quaternion();
  }

  /**
   * Attaches loaded FH5 GLB vehicle graph + real FH5 per-part baked AO (COLOR_0) +
   * real brake rotors & red calipers + real FH5 splatterMask.swatchbin dynamic Baja mud shader +
   * real baked ground_AO + BFGoodrich tire normals + real FH5 Rally Helmet!
   */
  attachModel(root, { groundAoTexture = null, tireNormalMap = null, splatterMaskTexture = null, driverTemplate = null } = {}) {
    this.disposeVisuals();
    this.root = root;
    this.wheelNodes = {};
    this.caliperNodes = {};
    this.taillightMats = [];
    this.headlightMats = [];
    this.rotorMats = [];
    this.brakeSprites = [];
    this.headlightSprites = [];
    this.paintMats = [];
    this.suspensionLinks = [];
    this.revRockRoll = 0;
    this.dirtiness = 0.08;
    this.dirtUniform.value = 0.08;
    this.bodyDamage = 0;
    this.damageUniform.value = 0;
    this.brakeDiscTemp = 0;

    if (tireNormalMap) {
      tireNormalMap.wrapS = THREE.RepeatWrapping;
      tireNormalMap.wrapT = THREE.RepeatWrapping;
      tireNormalMap.colorSpace = THREE.NoColorSpace;
    }
    if (splatterMaskTexture) {
      splatterMaskTexture.wrapS = THREE.RepeatWrapping;
      splatterMaskTexture.wrapT = THREE.RepeatWrapping;
      splatterMaskTexture.colorSpace = THREE.NoColorSpace;
    }

    const dirtUniform = this.dirtUniform;
    const damageUniform = this.damageUniform;
    const applyMudSplatterShader = (mat, mudStrength = 1.0) => {
      mat.customProgramCacheKey = () => `fh5_car_mud_${mat.name || "m"}_${mudStrength}_${splatterMaskTexture ? 1 : 0}`;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uSplatterMap = { value: splatterMaskTexture };
        shader.uniforms.uHasSplatter = { value: splatterMaskTexture ? 1.0 : 0.0 };
        shader.uniforms.uDirtiness = dirtUniform;
        shader.uniforms.uMudStrength = { value: mudStrength };
        shader.uniforms.uBodyDamage = damageUniform;
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nuniform float uBodyDamage;\nvarying vec3 vCarLocalPos;\nvarying vec3 vCarLocalNrm;")
          .replace(
            "#include <begin_vertex>",
            `#include <begin_vertex>
            if (uBodyDamage > 0.005) {
              float fenderZone = smoothstep(0.62, 1.02, abs(transformed.x)) * (1.0 - smoothstep(0.45, 1.25, transformed.y));
              float dentWave = sin(transformed.z * 5.8 + transformed.y * 7.2) * 0.052 * uBodyDamage * fenderZone;
              transformed.x -= sign(transformed.x) * (0.042 * uBodyDamage * fenderZone + abs(dentWave));
            }
            vCarLocalPos = transformed;
            vCarLocalNrm = normalize(objectNormal);`,
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
            uniform sampler2D uSplatterMap;
            uniform float uHasSplatter;
            uniform float uDirtiness;
            uniform float uMudStrength;
            uniform float uBodyDamage;
            varying vec3 vCarLocalPos;
            varying vec3 vCarLocalNrm;`,
          )
          .replace(
            "#include <map_fragment>",
            `#include <map_fragment>
            {
              vec2 splatUvSide = vec2(vCarLocalPos.z * 0.48 + 0.5, vCarLocalPos.y * 0.85);
              vec2 splatUvRear = vec2(vCarLocalPos.x * 0.55 + 0.5, vCarLocalPos.y * 0.85);
              float sideW = abs(vCarLocalNrm.x);
              vec2 splatUv = mix(splatUvRear, splatUvSide, smoothstep(0.25, 0.72, sideW));
              float procSpeck = fract(sin(dot(floor(splatUv * 38.0), vec2(12.9898, 78.233))) * 43758.5453);
              vec4 splat = uHasSplatter > 0.5 ? texture2D(uSplatterMap, splatUv) : vec4(0.35 + procSpeck * 0.65, procSpeck * 0.5, 0.0, 1.0);
              float lowZone = 1.0 - smoothstep(0.32, 1.38, vCarLocalPos.y);
              float rearSpray = smoothstep(-0.3, -2.1, vCarLocalPos.z) * 0.42;
              float mudMask = clamp((splat.r * 1.15 + splat.g * 0.45) * (lowZone + rearSpray) * uDirtiness * uMudStrength, 0.0, 0.86);
              float fineDust = clamp((0.35 + splat.r * 0.65) * (0.28 + lowZone * 0.65) * uDirtiness * 0.42 * uMudStrength, 0.0, 0.45);
              vec3 terracottaMud = vec3(0.29, 0.145, 0.078);
              vec3 dryBajaDust = vec3(0.56, 0.37, 0.23);
              diffuseColor.rgb = mix(diffuseColor.rgb, dryBajaDust, fineDust);
              diffuseColor.rgb = mix(diffuseColor.rgb, terracottaMud, mudMask);
              if (uBodyDamage > 0.02) {
                float scrapeBand = sideW * (1.0 - smoothstep(0.45, 1.25, vCarLocalPos.y));
                float scratchStreak = smoothstep(0.76, 0.96, sin(vCarLocalPos.y * 92.0 + vCarLocalPos.z * 6.5));
                float metalExpose = clamp(scrapeBand * scratchStreak * uBodyDamage * 1.4, 0.0, 0.75);
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.76, 0.78, 0.82), metalExpose);
              }
            }`,
          )
          .replace(
            "#include <roughnessmap_fragment>",
            `#include <roughnessmap_fragment>
            {
              float lowZoneR = 1.0 - smoothstep(0.35, 1.35, vCarLocalPos.y);
              roughnessFactor = clamp(roughnessFactor + lowZoneR * uDirtiness * 0.55 * uMudStrength + uBodyDamage * 0.18, 0.05, 0.96);
            }`,
          );
      };
      return mat;
    };

    // `vc`: the mesh carries a COLOR_0 attribute (baked FH5 per-part AO). Procedural models have none; enabling
    // vertexColors there makes WebGL read the missing attribute as (0, 0, 0) and the part renders black.
    const upgradeMat = (m, vc) => {
      if (!m) return m;
      const n = (m.name || "").toLowerCase();
      if (n === "taillight") {
        const cloned = m.clone();
        cloned.color = new THREE.Color(0x8a0909);
        cloned.emissive = new THREE.Color(0xaa0808);
        cloned.emissiveIntensity = 0.50;
        cloned.roughness = 0.14;
        cloned.metalness = 0.16;
        cloned.vertexColors = vc;
        this.taillightMats.push(cloned);
        return cloned;
      }
      if (n === "tail_glass") {
        const cloned = m.clone();
        cloned.color = new THREE.Color(0x4a0505);
        cloned.emissive = new THREE.Color(0x400404);
        cloned.emissiveIntensity = 0.22;
        cloned.roughness = 0.10;
        this.taillightMats.push(cloned);
        return cloned;
      }
      if (n === "headlight") {
        const cloned = m.clone();
        cloned.emissive = new THREE.Color(0xfff1d0);
        cloned.emissiveIntensity = 0.35;
        this.headlightMats.push(cloned);
        return cloned;
      }
      if (n === "head_glass" || n === "lightbar_lens") {
        const cloned = m.clone();
        cloned.color = new THREE.Color(0xc8ced6);
        cloned.emissive = new THREE.Color(0xfff2d8);
        cloned.emissiveIntensity = 0.0;
        cloned.roughness = 0.14;
        cloned.metalness = 0.80;
        this.headlightMats.push(cloned);
        return cloned;
      }
      if (n === "body_livery" || n === "car_paint" || n === "accent_stripe") {
        const baseRough = n === "body_livery" ? 0.26 : 0.22;
        const phys = new THREE.MeshPhysicalMaterial({
          name: m.name,
          color: m.color ? m.color.clone() : new THREE.Color(0xffffff),
          map: m.map || null,
          vertexColors: vc, // Applies REAL per-part baked FH5 AO maps (COLOR_0) when present
          roughness: baseRough,
          metalness: n === "body_livery" ? 0.22 : 0.38,
          clearcoat: 0.92,
          clearcoatRoughness: 0.09,
          reflectivity: 0.92,
          envMapIntensity: 1.45,
          side: m.side,
        });
        phys.userData.baseRoughness = baseRough;
        applyMudSplatterShader(phys, 1.0);
        this.paintMats.push(phys);
        return phys;
      }
      if (n === "fox_red_anodized" || n === "shock_red") {
        const cloned = m.clone();
        cloned.color = new THREE.Color(0xc21412);
        cloned.metalness = 0.84;
        cloned.roughness = 0.22;
        cloned.envMapIntensity = 1.45;
        cloned.vertexColors = vc;
        return cloned;
      }
      if (n === "caliper_red") {
        const cloned = m.clone();
        cloned.color = new THREE.Color(0xd11714);
        cloned.metalness = 0.62;
        cloned.roughness = 0.24;
        cloned.envMapIntensity = 1.35;
        cloned.vertexColors = vc;
        return cloned;
      }
      if (n === "brake_rotor") {
        const cloned = m.clone();
        cloned.color = new THREE.Color(0xb2b6bc);
        cloned.emissive = new THREE.Color(0xff3408);
        cloned.emissiveIntensity = 0.0;
        cloned.metalness = 0.92;
        cloned.roughness = 0.28;
        cloned.envMapIntensity = 1.65;
        cloned.vertexColors = vc;
        this.rotorMats.push(cloned);
        return cloned;
      }
      if (n === "coil_spring") {
        const cloned = m.clone();
        cloned.color = new THREE.Color(0x1f6fd4);
        cloned.metalness = 0.68;
        cloned.roughness = 0.28;
        cloned.vertexColors = vc;
        return cloned;
      }
      if (n === "carbon_fiber") {
        const cloned = m.clone();
        cloned.color = new THREE.Color(0x131518);
        cloned.metalness = 0.28;
        cloned.roughness = 0.26;
        cloned.envMapIntensity = 1.25;
        cloned.vertexColors = vc;
        applyMudSplatterShader(cloned, 0.75);
        return cloned;
      }
      if (n === "cage_metal" || n === "cage_satin_steel") {
        const cloned = m.clone();
        cloned.color = new THREE.Color(n === "cage_satin_steel" ? 0x383d46 : 0x1a1d22);
        cloned.metalness = 0.58;
        cloned.roughness = 0.40;
        cloned.envMapIntensity = 1.15;
        cloned.vertexColors = vc;
        applyMudSplatterShader(cloned, 0.65);
        return cloned;
      }
      if (n === "chrome" || n === "offroad_rim" || n === "exhaust_metal") {
        const cloned = m.clone();
        cloned.roughness = n === "chrome" ? 0.14 : 0.26;
        cloned.metalness = 0.94;
        cloned.envMapIntensity = 1.65;
        cloned.vertexColors = vc;
        applyMudSplatterShader(cloned, 0.50);
        return cloned;
      }
      if (n === "offroad_tire") {
        const cloned = m.clone();
        cloned.color.setHex(0x1b1d20);
        cloned.roughness = 0.78;
        cloned.metalness = 0.06;
        cloned.vertexColors = vc;
        if (tireNormalMap) {
          cloned.normalMap = tireNormalMap;
          cloned.normalScale = new THREE.Vector2(1.85, 1.85);
        }
        // Sculpted mud-terrain knobby tread blocks + dusty groove contrast so tires never look like smooth cylinders!
        cloned.customProgramCacheKey = () => `rally_knobby_tire_${tireNormalMap ? 1 : 0}`;
        cloned.onBeforeCompile = (shader) => {
          shader.uniforms.uDirtiness = dirtUniform;
          shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nvarying vec3 vTirePos;\nvarying vec3 vTireNrm;")
            .replace("#include <begin_vertex>", "#include <begin_vertex>\nvTirePos = position;\nvTireNrm = normalize(objectNormal);");
          shader.fragmentShader = shader.fragmentShader
            .replace(
              "#include <common>",
              `#include <common>
              uniform float uDirtiness;
              varying vec3 vTirePos;
              varying vec3 vTireNrm;`,
            )
            .replace(
              "#include <map_fragment>",
              `#include <map_fragment>
              {
                float ang = atan(vTirePos.y, vTirePos.z);
                float lugsAround = 28.0;
                float rowShift = step(0.0, sin(vTirePos.x * 26.0)) * 1.57;
                float treadWave = sin(ang * lugsAround + rowShift);
                float acrossMask = 1.0 - smoothstep(0.11, 0.20, abs(vTirePos.x));
                float lugTop = smoothstep(-0.15, 0.45, treadWave) * acrossMask;
                float groove = (1.0 - lugTop) * acrossMask;
                // Sidewall radial shoulder ribs
                float sideMask = smoothstep(0.60, 0.92, abs(vTireNrm.x));
                float rRad = length(vTirePos.yz);
                float shoulderLug = smoothstep(0.2, 0.7, sin(ang * 28.0)) * smoothstep(0.30, 0.44, rRad) * sideMask;

                vec3 rubberLug = vec3(0.09, 0.095, 0.105);
                vec3 grooveMud = mix(vec3(0.16, 0.12, 0.09), vec3(0.46, 0.28, 0.16), clamp(uDirtiness * 1.35, 0.15, 0.92));
                diffuseColor.rgb = mix(rubberLug * 0.75, rubberLug * 1.32, lugTop + shoulderLug * 0.65);
                diffuseColor.rgb = mix(diffuseColor.rgb, grooveMud, groove * 0.78);
              }`,
            );
        };
        return cloned;
      }
      if (n === "dark_trim" || n === "plate_dark" || n === "chassis_metal") {
        const cloned = m.clone();
        cloned.color = new THREE.Color(n === "chassis_metal" ? 0x1e2126 : 0x121417);
        cloned.roughness = n === "chassis_metal" ? 0.46 : 0.78;
        cloned.metalness = n === "chassis_metal" ? 0.56 : 0.12;
        cloned.vertexColors = vc;
        applyMudSplatterShader(cloned, 0.90);
        return cloned;
      }
      if (n === "window_glass") {
        return new THREE.MeshPhysicalMaterial({
          name: m.name,
          color: new THREE.Color(0x0a1118),
          roughness: 0.05,
          metalness: 0.1,
          clearcoat: 1.0,
          clearcoatRoughness: 0.04,
          transparent: true,
          opacity: 0.46,
          envMapIntensity: 1.85,
        });
      }
      return m;
    };

    root.traverse((obj) => {
      if (obj.name === "body") this.bodyNode = obj;
      if (obj.name === "wheel_FL") this.wheelNodes.FL = obj;
      if (obj.name === "wheel_FR") this.wheelNodes.FR = obj;
      if (obj.name === "wheel_RL") this.wheelNodes.RL = obj;
      if (obj.name === "wheel_RR") this.wheelNodes.RR = obj;
      if (obj.name === "caliper_FL") this.caliperNodes.FL = obj;
      if (obj.name === "caliper_FR") this.caliperNodes.FR = obj;
      if (obj.name === "caliper_RL") this.caliperNodes.RL = obj;
      if (obj.name === "caliper_RR") this.caliperNodes.RR = obj;
      if (obj.isMesh) {
        // Guard against any degenerate (0,0,0) vertex normals that could produce NaN in HDR UnrealBloomPass!
        const nAttr = obj.geometry?.attributes?.normal;
        if (nAttr) {
          let fixed = false;
          for (let i = 0; i < nAttr.count; i++) {
            const nx = nAttr.getX(i), ny = nAttr.getY(i), nz = nAttr.getZ(i);
            const lenSq = nx * nx + ny * ny + nz * nz;
            if (!Number.isFinite(lenSq) || lenSq < 1e-6) {
              nAttr.setXYZ(i, 0, 1, 0);
              fixed = true;
            }
          }
          if (fixed) nAttr.needsUpdate = true;
        }
        obj.castShadow = true;
        obj.receiveShadow = true;
        const vc = !!obj.geometry?.attributes?.color;
        obj.material = Array.isArray(obj.material) ? obj.material.map((mat) => upgradeMat(mat, vc)) : upgradeMat(obj.material, vc);
      }
    });

    for (const w of this.wheels) {
      const node = this.wheelNodes[w.key];
      if (node) w.restNodeY = node.position.y;
      const cal = this.caliperNodes[w.key];
      if (cal) w.restCaliperY = cal.position.y;
    }

    // Build articulating Trophy-Truck A-arm control links & compact coilover struts tucked cleanly inside wheel wells!
    const armGeo = new THREE.BoxGeometry(0.44, 0.045, 0.14);
    const strutGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.34, 8);
    const armMat = new THREE.MeshStandardMaterial({ color: 0x22262c, metalness: 0.72, roughness: 0.36 });
    const strutMat = new THREE.MeshStandardMaterial({ color: 0xc81916, metalness: 0.78, roughness: 0.24 });
    this._suspSharedDisposables = [armGeo, strutGeo, armMat, strutMat];

    for (const w of this.wheels) {
      const node = this.wheelNodes[w.key];
      if (!node) continue;
      const nodeX = node.position.x;
      const sideSign = nodeX >= 0 ? 1 : -1;
      const pivotX = nodeX - sideSign * 0.42;
      const pivotY = (w.restNodeY ?? this.wheelRadius) - 0.04;
      const pivotZ = node.position.z;

      const armPivot = new THREE.Group();
      armPivot.position.set(pivotX, pivotY, pivotZ);
      const armMesh = new THREE.Mesh(armGeo, armMat);
      armMesh.position.set(sideSign * 0.20, 0, 0);
      armPivot.add(armMesh);

      const strutMesh = new THREE.Mesh(strutGeo, strutMat);
      strutMesh.position.set(nodeX - sideSign * 0.26, pivotY + 0.14, pivotZ - 0.05);
      strutMesh.rotation.z = sideSign * 0.22;

      root.add(armPivot, strutMesh);
      this.suspensionLinks.push({ wheel: w, sideSign, armPivot, strutMesh, baseStrutY: pivotY + 0.14 });
    }

    // Fallback brake rotors inside wheel hubs if the car model did not supply `brake_rotor` meshes,
    // so EVERY truck gets glowing cherry-red hot brake discs under hard corner braking!
    if (this.rotorMats.length === 0) {
      const fbRotorGeo = new THREE.CylinderGeometry(this.wheelRadius * 0.56, this.wheelRadius * 0.56, 0.045, 16);
      fbRotorGeo.rotateZ(Math.PI / 2);
      const fbRotorMat = new THREE.MeshStandardMaterial({
        color: 0xaeb4bc,
        emissive: 0xff3408,
        emissiveIntensity: 0.0,
        metalness: 0.90,
        roughness: 0.30,
      });
      this.rotorMats.push(fbRotorMat);
      this._suspSharedDisposables.push(fbRotorGeo, fbRotorMat);
      for (const w of this.wheels) {
        const node = this.wheelNodes[w.key];
        if (!node) continue;
        const sideSign = w.local.x >= 0 ? 1 : -1;
        const rMesh = new THREE.Mesh(fbRotorGeo, fbRotorMat);
        rMesh.position.set(-sideSign * 0.08, 0, 0);
        node.add(rMesh);
        if (!this._fallbackRotorMeshes) this._fallbackRotorMeshes = [];
        this._fallbackRotorMeshes.push(rMesh);
      }
    }

    // Fallback physical ruby taillight lenses if the procedural truck model has no `taillight` material!
    if (this.taillightMats.length === 0) {
      const fbTailGeo = new THREE.BoxGeometry(0.28, 0.14, 0.06);
      const fbTailMat = new THREE.MeshStandardMaterial({
        color: 0x8a0909,
        emissive: 0xff140c,
        emissiveIntensity: 0.45,
        roughness: 0.16,
        metalness: 0.20,
      });
      this.taillightMats.push(fbTailMat);
      this._suspSharedDisposables.push(fbTailGeo, fbTailMat);
      const rearZ = (this.wheels[2]?.local.z ?? -1.5) - 0.76;
      const tailY = Math.min(1.12, (this.dimensions.height || 2.2) * 0.44);
      const halfX = Math.max(0.62, (this.dimensions.width || 2.1) * 0.34);
      this._fallbackTailMeshes = [];
      for (const sx of [-1, 1]) {
        const tm = new THREE.Mesh(fbTailGeo, fbTailMat);
        tm.position.set(sx * halfX, tailY, rearZ);
        root.add(tm);
        this._fallbackTailMeshes.push(tm);
      }
    }

    // Mount authentic FH5 Rally Driver Helmet at the car's REAL Locators.xml `carLocator_seatCamLF`!
    const locs = this.fh5?.locators || {};
    if (driverTemplate) {
      const seatLoc = locs.carLocator_seatCamLF;
      const drv = driverTemplate.clone(true);
      const yShift = this.wheelRadius;
      if (seatLoc) {
        // carLocator_seatCamLF is driver eye level; place bottom of helmet ~12cm below eye height
        drv.position.set(seatLoc[0], seatLoc[1] + yShift - 0.16, seatLoc[2] - 0.05);
      } else {
        drv.position.set(0.38, 1.35, -0.05);
      }
      drv.scale.setScalar(1.06);
      drv.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      root.add(drv);
      this.driverMesh = drv;
    }

    // Mount rear brake glow sprites at REAL Locators.xml `carLocator_taillightL/R` (or fallback)!
    const brakeTex = getBrakeGlowTexture();
    if (brakeTex) {
      const yShift = this.wheelRadius;
      const tailL = locs.carLocator_taillightL;
      const tailR = locs.carLocator_taillightR;
      const positions = tailL && tailR
        ? [
            [tailL[0], tailL[1] + yShift, tailL[2] - 0.06],
            [tailR[0], tailR[1] + yShift, tailR[2] - 0.06],
          ]
        : [
            [Math.max(0.62, this.dimensions.width * 0.34), Math.min(1.18, this.dimensions.height * 0.45), (this.wheels[2]?.local.z ?? -1.5) - 0.78],
            [-Math.max(0.62, this.dimensions.width * 0.34), Math.min(1.18, this.dimensions.height * 0.45), (this.wheels[2]?.local.z ?? -1.5) - 0.78],
          ];
      for (const [tx, ty, tz] of positions) {
        const spMat = new THREE.SpriteMaterial({
          map: brakeTex,
          color: 0xff1610,
          transparent: true,
          opacity: 0.14,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const sp = new THREE.Sprite(spMat);
        sp.position.set(tx, ty, tz);
        sp.scale.set(0.24, 0.24, 1);
        root.add(sp);
        this.brakeSprites.push(sp);
      }
    }

    // Mount authentic baked FH5 ground_AO contact shadow under chassis
    const shadowTex = groundAoTexture || getContactShadowTexture();
    if (shadowTex && root.parent) {
      const sw = (this.dimensions.width || 2.2) * (groundAoTexture ? 1.70 : 1.48);
      const sl = (this.dimensions.length || 5.3) * (groundAoTexture ? 1.32 : 1.18);
      const sGeo = new THREE.PlaneGeometry(sw, sl);
      sGeo.rotateX(-Math.PI / 2);
      const sMat = new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
      });
      this.shadowMesh = new THREE.Mesh(sGeo, sMat);
      this.shadowMesh.frustumCulled = false;
      this.shadowMesh.userData.noGtao = true;
      root.parent.add(this.shadowMesh);
    }

    // Mount projected ground headlight beam pool + front LED lens halos at REAL Locators.xml `carLocator_headlightL/R`!
    const beamTex = getHeadlightBeamTexture();
    if (beamTex && root.parent) {
      const bGeo = new THREE.PlaneGeometry(9.5, 22.0);
      bGeo.rotateX(-Math.PI / 2);
      const bMat = new THREE.MeshBasicMaterial({
        map: beamTex,
        color: 0xfff3d6,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
      });
      this.beamMesh = new THREE.Mesh(bGeo, bMat);
      this.beamMesh.visible = false;
      this.beamMesh.frustumCulled = false;
      this.beamMesh.userData.noGtao = true;
      root.parent.add(this.beamMesh);

      const hlTex = getBrakeGlowTexture();
      if (hlTex) {
        const yShift = this.wheelRadius;
        const headL = locs.carLocator_headlightL;
        const headR = locs.carLocator_headlightR;
        const hlCoords = headL && headR
          ? [
              [headL[0], headL[1] + yShift, headL[2] + 0.08],
              [headR[0], headR[1] + yShift, headR[2] + 0.08],
            ]
          : [
              [Math.max(0.58, this.dimensions.width * 0.32), 0.94, (this.wheels[0]?.local.z ?? 1.5) + 0.78],
              [-Math.max(0.58, this.dimensions.width * 0.32), 0.94, (this.wheels[0]?.local.z ?? 1.5) + 0.78],
            ];
        for (const [hx, hy, hz] of hlCoords) {
          const hsMat = new THREE.SpriteMaterial({
            map: hlTex,
            color: 0xfff4d8,
            transparent: true,
            opacity: 0.0,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          });
          const hs = new THREE.Sprite(hsMat);
          hs.position.set(hx, hy, hz);
          hs.scale.set(0.45, 0.45, 1);
          root.add(hs);
          this.headlightSprites.push(hs);
        }
      }
    }

    this.syncVisuals();
  }

  disposeVisuals() {
    if (this.shadowMesh) {
      this.shadowMesh.parent?.remove(this.shadowMesh);
      this.shadowMesh.geometry.dispose();
      this.shadowMesh.material.dispose();
      this.shadowMesh = null;
    }
    if (this.driverMesh) {
      this.driverMesh.parent?.remove(this.driverMesh);
      this.driverMesh = null;
    }
    for (const sp of this.brakeSprites) {
      sp.parent?.remove(sp);
      sp.material.dispose();
    }
    this.brakeSprites = [];
    for (const hs of this.headlightSprites) {
      hs.parent?.remove(hs);
      hs.material.dispose();
    }
    this.headlightSprites = [];
    if (this.beamMesh) {
      this.beamMesh.parent?.remove(this.beamMesh);
      this.beamMesh.geometry.dispose();
      this.beamMesh.material.dispose();
      this.beamMesh = null;
    }
    if (this.suspensionLinks) {
      for (const link of this.suspensionLinks) {
        link.armPivot.parent?.remove(link.armPivot);
        link.strutMesh.parent?.remove(link.strutMesh);
      }
      this.suspensionLinks = [];
    }
    if (this._fallbackRotorMeshes) {
      for (const rm of this._fallbackRotorMeshes) rm.parent?.remove(rm);
      this._fallbackRotorMeshes = null;
    }
    if (this._fallbackTailMeshes) {
      for (const tm of this._fallbackTailMeshes) tm.parent?.remove(tm);
      this._fallbackTailMeshes = null;
    }
    if (this._suspSharedDisposables) {
      for (const d of this._suspSharedDisposables) d.dispose();
      this._suspSharedDisposables = null;
    }
  }

  reset(x, z, yaw = 0) {
    const info = this.terrain.sampleAt(x, z);
    this.position.set(x, info.y + 0.02, z);
    this.velocity.set(0, 0, 0);
    this.prevVelocity.set(0, 0, 0);
    this.longG = 0;
    this.latG = 0;
    this.yaw = yaw;
    const sy = Math.sin(yaw);
    const cy = Math.cos(yaw);
    const hFwd = this.terrain.sampleAt(x + sy * 1.5, z + cy * 1.5).y;
    const hRear = this.terrain.sampleAt(x - sy * 1.5, z - cy * 1.5).y;
    const hLeft = this.terrain.sampleAt(x + cy * 1.0, z - sy * 1.0).y;
    const hRight = this.terrain.sampleAt(x - cy * 1.0, z + sy * 1.0).y;
    this.pitch = THREE.MathUtils.clamp(-Math.atan2(hFwd - hRear, 3.0), -0.45, 0.45);
    this.roll = THREE.MathUtils.clamp(Math.atan2(hLeft - hRight, 2.0), -0.45, 0.45);
    this.yawRate = 0;
    this.pitchRate = 0;
    this.rollRate = 0;
    this.steerAngle = 0;
    this.steerInput = 0;
    this._digitalSteerFiltered = 0;
    this._steerHoldTime = 0;
    this.throttleInput = 0;
    this.brakeInput = 0;
    this.driftAngle = 0;
    this.speed = 0;
    this.speedKmh = 0;
    this.lateralSpeed = 0;
    this.slipRatio = 0;
    this.rpm = this.idleRpm;
    this.gear = 1;
    this.shiftTimer = 0;
    this.justShifted = false;
    this.justBackfired = false;
    this._prevThrottleForBackfire = 0;
    this._backfireCooldown = 0;
    this.brakeDiscTemp = 0;
    this.airTime = 0;
    this.lastLandingImpact = 0;
    this.groundedCount = 4;
    this.surface = info.surface;
    this.syncVisuals();
  }

  /**
   * Advances vehicle physics using authentic ForzaTech 4-wheel tire + torque curve + multi-gear drivetrain.
   */
  step(ctrl, dt) {
    const h = Math.min(dt, 0.033);
    const throttle = Math.max(0, Math.min(1, ctrl.throttle || 0));
    const brake = Math.max(0, Math.min(1, ctrl.brake || 0));
    const steerRaw = Math.max(-1, Math.min(1, ctrl.steer || 0));
    const handbrake = !!ctrl.handbrake;

    this.throttleInput = throttle;
    this.brakeInput = brake;
    this.braking = brake > 0.1 || handbrake;
    this.handbraking = handbrake;
    this.boosting = false;
    this.justShifted = false;
    this.prevVelocity.copy(this.velocity);

    const sy = Math.sin(this.yaw);
    const cy = Math.cos(this.yaw);
    _fwd.set(sy, 0, cy);
    _right.set(cy, 0, -sy); // +X left in RH (+Z forward, +Y up)

    // 1. Sample terrain height & authentic FH5 surfaceTypes.xml profile under all 4 wheels.
    let grounded = 0;
    let avgGroundY = 0;
    let avgFricScale = 0;
    let avgRearGripMul = 0;
    let avgHbGripMul = 0;
    let avgPeakSaDeg = 0;
    let avgLinearDrag = 0;
    const hWheel = [];

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const wx = this.position.x + _right.x * w.local.x + _fwd.x * w.local.z;
      const wz = this.position.z + _right.z * w.local.x + _fwd.z * w.local.z;
      const info = this.terrain.sampleAt(wx, wz);
      hWheel[i] = info.y;
      w.worldPos.set(wx, info.y, wz);
      w.surface = info.surface;

      const wheelBaseY = this.position.y + (w.local.z * -Math.sin(this.pitch)) + (w.local.x * Math.sin(this.roll));
      const clearance = wheelBaseY - info.y;
      const restLen = w.front ? this.suspensionRestF : this.suspensionRestR;
      const maxDroop = this.suspensionTravel * 0.92;
      if (clearance <= maxDroop) {
        w.grounded = true;
        grounded++;
        const targetComp = THREE.MathUtils.clamp(-clearance * 0.72, -maxDroop * 0.45, restLen * 0.62);
        const dampRate = targetComp > w.compression ? 18 : 11; // Asymmetric bump vs rebound!
        w.compression += (targetComp - w.compression) * Math.min(1, dampRate * h);
        avgGroundY += info.y;
        avgFricScale += info.surface.frictionScale ?? 0.95;
        avgRearGripMul += info.surface.rearGripMultiplier ?? 0.93;
        avgHbGripMul += info.surface.handbrakeGripMultiplier ?? 0.5;
        avgPeakSaDeg += info.surface.offroadDryPeakSA ?? 12.0;
        avgLinearDrag += info.surface.linearDrag ?? 0.03;
      } else {
        w.grounded = false;
        w.compression += (-maxDroop * 0.45 - w.compression) * Math.min(1, 7 * h);
      }
    }

    const prevGrounded = this.groundedCount;
    this.groundedCount = grounded;
    const centerSample = this.terrain.sampleAt(this.position.x, this.position.z);
    this.surface = centerSample.surface;

    // 2. Vertical suspension dynamics (ForzaTech List_SpringDamperPhysics asymmetric bump/rebound!).
    this.lastLandingImpact = 0;
    if (grounded > 0) {
      avgGroundY /= grounded;
      avgFricScale = (avgFricScale / grounded) * (this.weatherGripScale || 1.0);
      avgRearGripMul /= grounded;
      avgHbGripMul /= grounded;
      avgPeakSaDeg /= grounded;
      avgLinearDrag /= grounded;

      if (prevGrounded === 0 && this.airTime > 0.25) {
        this.lastLandingImpact = Math.min(1.0, Math.abs(this.velocity.y) / 14.0);
      }
      this.airTime = 0;

      const dy = avgGroundY - this.position.y;
      const omega0 = this.springFreqHz * Math.PI * 2;
      const springK = omega0 * omega0;
      // Real ForzaTech asymmetric damping: stiffer rebound than bump so trucks absorb dunes cleanly without pogoing!
      const zeta = this.velocity.y > 0 ? 1.05 : (0.62 + this.bumpDampRatio * 0.45);
      const dampC = 2 * zeta * omega0;
      const springAcc = dy * springK - this.velocity.y * dampC;
      this.velocity.y += (springAcc - GRAVITY * (1 - grounded / 4)) * h;

      if (this.position.y < avgGroundY - 0.14) {
        this.position.y = avgGroundY - 0.14;
        if (this.velocity.y < 0) this.velocity.y *= 0.12;
      }
    } else {
      this.airTime += h;
      this.velocity.y -= GRAVITY * 1.08 * h;
    }

    // 3. Speed-Sensitive Progressive Steering + Castor Self-Aligning Drift Assist!
    let vFwd = this.velocity.x * _fwd.x + this.velocity.z * _fwd.z;
    let vLat = this.velocity.x * _right.x + this.velocity.z * _right.z;
    const absFwd = Math.abs(vFwd);
    const totalSpd = Math.hypot(vFwd, vLat);
    const bodySlipRad = totalSpd > 2.0 ? Math.atan2(vLat, Math.max(1.0, absFwd)) : 0;
    this.driftAngle = bodySlipRad;

    // Progressive keyboard digital-to-analog filter: micro-taps make silky straight-line corrections,
    // while holding A/D > 95ms ramps smoothly to full cornering authority!
    let effSteerCmd = steerRaw;
    if (ctrl.isDigitalSteer) {
      if (steerRaw !== 0) {
        const reversedDir = this._digitalSteerFiltered !== 0 && Math.sign(steerRaw) !== Math.sign(this._digitalSteerFiltered);
        this._steerHoldTime = reversedDir ? 0 : Math.min(0.25, this._steerHoldTime + h);
        const holdGain = 0.44 + 0.56 * THREE.MathUtils.smoothstep(this._steerHoldTime, 0.0, 0.11);
        const targetCmd = steerRaw * holdGain;
        const rampRate = reversedDir ? 18.0 : 12.5;
        this._digitalSteerFiltered += (targetCmd - this._digitalSteerFiltered) * Math.min(1, rampRate * h);
      } else {
        this._steerHoldTime = 0;
        this._digitalSteerFiltered *= Math.exp(-18.0 * h);
        if (Math.abs(this._digitalSteerFiltered) < 0.008) this._digitalSteerFiltered = 0;
      }
      effSteerCmd = this._digitalSteerFiltered;
    }
    this.steerInput = effSteerCmd;

    // Speed-sensitive max steering angle with generous mid/high-speed turn-in authority (eliminates understeer push!)
    const latGMax = (this.steerMaxGees * 1.75) * GRAVITY * (avgFricScale || 0.92);
    const peakSlipRad = THREE.MathUtils.degToRad(avgPeakSaDeg || 11.5);
    const gLimitedAngle = absFwd > 4.0
      ? Math.atan((this.wheelbase * latGMax) / (absFwd * absFwd)) + peakSlipRad * 0.92
      : this.steerFilteredMaxRad;
    let maxSteerNow = THREE.MathUtils.clamp(gLimitedAngle, THREE.MathUtils.degToRad(12.5), this.steerFilteredMaxRad);

    // Countersteer assist + natural front-axle castor self-alignment into the velocity vector during slides!
    const isCountersteering = effSteerCmd !== 0 && Math.sign(effSteerCmd) === Math.sign(bodySlipRad) && Math.abs(bodySlipRad) > 0.08;
    if (isCountersteering) {
      maxSteerNow = Math.min(this.steerMaxRad, maxSteerNow + Math.abs(bodySlipRad) * 0.95);
    }

    let castorAlignAngle = 0;
    if (ctrl.isDigitalSteer && grounded > 0 && vFwd > 4.5 && Math.abs(bodySlipRad) > 0.05) {
      // Front wheels naturally weathervane into the velocity vector (82% castor self-steer when releasing keys, 35% assist while steering)
      const releaseBlend = 1.0 - Math.min(0.65, Math.abs(steerRaw) * 0.65);
      castorAlignAngle = THREE.MathUtils.clamp(bodySlipRad * 0.84 * releaseBlend, -this.steerMaxRad * 0.88, this.steerMaxRad * 0.88);
    }

    const targetSteer = THREE.MathUtils.clamp(effSteerCmd * maxSteerNow + castorAlignAngle, -this.steerMaxRad, this.steerMaxRad);
    const rate = isCountersteering
      ? this.steerCountersteerRateRad
      : (Math.abs(targetSteer) > Math.abs(this.steerAngle) ? this.steerTurnRateRad : this.steerStraightenRateRad);
    const maxStep = rate * h;
    const deltaSteer = THREE.MathUtils.clamp(targetSteer - this.steerAngle, -maxStep, maxStep);
    this.steerAngle += deltaSteer;

    // 4. Authentic 4-Wheel Tire Forces + AWD Front-Pull Vectoring + Trail-Braking Turn-In!
    if (grounded > 0) {
      const groundFactor = 0.48 + 0.52 * (grounded / 4);
      const hFront = (hWheel[0] + hWheel[1]) * 0.5;
      const hRear = (hWheel[2] + hWheel[3]) * 0.5;
      const hLeft = (hWheel[0] + hWheel[2]) * 0.5;
      const hRight = (hWheel[1] + hWheel[3]) * 0.5;
      const trackW = Math.max(1.6, Math.abs(this.wheels[0].local.x - this.wheels[1].local.x));
      const slopePitch = Math.atan2(hFront - hRear, this.wheelbase);
      const slopeRoll = Math.atan2(hLeft - hRight, trackW);

      // Dynamic pitch (squat/dive) & roll (body lean) from longitudinal & lateral G-forces!
      const squatPitch = THREE.MathUtils.clamp(-this.longG * 0.092, -0.15, 0.15);
      const leanRoll = THREE.MathUtils.clamp(this.latG * 0.115, -0.21, 0.21);
      const targetPitch = -slopePitch + squatPitch;
      const targetRoll = slopeRoll + leanRoll;
      this.pitch += (targetPitch - this.pitch) * Math.min(1, 10.5 * h);
      this.roll += (targetRoll - this.roll) * Math.min(1, 9.2 * h);

      // 4A. Sport Transmission with Drift Gear-Hold & Aggressive Braking Rev-Match Downshift!
      if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - h);
      const gearRatio = vFwd < -0.6 && brake > 0.1 && throttle < 0.1
        ? Math.abs(this.reverseGearRatio)
        : this.gearRatios[Math.max(0, Math.min(this.numGears - 1, this.gear - 1))];
      const totalRatio = gearRatio * this.finalDriveRatio;

      const wheelOmega = absFwd / this.wheelRadius;
      const coupledRpm = (wheelOmega * totalRatio * 60) / (2 * Math.PI);
      const slideRevBoost = Math.abs(bodySlipRad) > 0.16 && throttle > 0.4 ? this.redlineRpm * 0.22 * Math.min(1, Math.abs(bodySlipRad)) : 0;
      const clutchSlipRpm = this.idleRpm + throttle * (this.redlineRpm * 0.50) + slideRevBoost;
      const targetRpm = Math.min(this.maxRpm, Math.max(coupledRpm, clutchSlipRpm * (this.gear <= 2 ? 1.0 : 0.48)));
      this.rpm += (targetRpm - this.rpm) * Math.min(1, 18 * h);

      const holdingDrift = Math.abs(bodySlipRad) > 0.24 && throttle > 0.35;
      if (vFwd >= -0.3 && this.shiftTimer <= 0) {
        if (!holdingDrift && this.rpm > this.redlineRpm * 0.955 && this.gear < this.numGears && throttle > 0.25) {
          this.gear += 1;
          this.shiftTimer = this.gearShiftTime * 0.75;
          this.justShifted = true;
          const nextRatio = this.gearRatios[this.gear - 1] * this.finalDriveRatio;
          this.rpm = Math.max(this.idleRpm, this.rpm * (nextRatio / totalRatio));
        } else if (this.gear > 1) {
          const prevRatio = this.gearRatios[this.gear - 2] * this.finalDriveRatio;
          const rpmInLower = (wheelOmega * prevRatio * 60) / (2 * Math.PI);
          const downshiftThresh = brake > 0.25 ? 0.85 : (throttle > 0.60 ? 0.80 : 0.58);
          if (rpmInLower < this.redlineRpm * downshiftThresh) {
            this.gear -= 1;
            this.shiftTimer = this.gearShiftTime * 0.65;
            this.rpm = Math.max(this.idleRpm, rpmInLower);
          }
        }
      }

      const rpmNorm = THREE.MathUtils.clamp((this.rpm - this.idleRpm) / Math.max(1000, this.redlineRpm - this.idleRpm), 0, 1);
      const curveFactor = sampleCurve(this.normTorqueCurve, rpmNorm);
      const revLimiterCut = this.rpm >= this.maxRpm * 0.988 ? 0.24 : 1.0;
      const shiftCut = this.shiftTimer > 0 ? 0.85 : 1.0;

      // Engine output torque (Nm) -> Drive force at contact patches (N)
      // Normalize power-to-weight ceiling so lightweight Ultra4 buggies launch in a realistic ~2.7s 0-100 rather than uncontrollable rocket wheelspin
      const pwrToWeight = this.peakTorqueNm / Math.max(1200, this.mass);
      const torqueScale = pwrToWeight > 0.42 ? 1.08 : 1.28;
      const engineTorqueNm = throttle > 0.02
        ? (this.peakTorqueNm * torqueScale) * (0.36 + 0.64 * curveFactor) * throttle * revLimiterCut * shiftCut
        : -this.engineBrakeTorque * Math.min(1, absFwd / 8.0);
      const drivetrainEff = 0.91;
      const totalDriveForceN = (engineTorqueNm * totalRatio * drivetrainEff) / this.wheelRadius;

      // 4B. Instantaneous + Filtered Weight Transfer so Trail-Braking & Lift-Off immediately bite the front tires!
      const downforceN = this.aeroDownforceCoeff * vFwd * vFwd;
      const totalLoadN = (this.mass * GRAVITY + downforceN) * groundFactor;
      const cgHeight = 0.84;
      const instantInputG = (throttle * 0.42) - (brake * 0.95) - (throttle < 0.08 && absFwd > 12 ? 0.18 : 0);
      const effectiveLongG = this.longG * 0.55 + instantInputG * 0.45;
      const weightTransferN = THREE.MathUtils.clamp(
        (this.mass * effectiveLongG * GRAVITY * cgHeight) / this.wheelbase,
        -totalLoadN * 0.30,
        totalLoadN * 0.30,
      );
      const loadFrontN = Math.max(totalLoadN * 0.22, totalLoadN * this.weightDist - weightTransferN);
      const loadRearN = Math.max(totalLoadN * 0.22, totalLoadN * (1 - this.weightDist) + weightTransferN);

      // 4C. Per-Axle Lateral Forces using Real Offroad Tire Curve + Trail-Brake Rotation!
      const muBase = avgFricScale * this.tireLatScaleOffroad * 1.16;
      const trailBrakeFrontBoost = brake > 0.05 && vFwd > 6.0 ? 1.0 + brake * 0.14 : 1.0;
      const liftOffRearRelease = throttle < 0.12 && absFwd > 14.0 && Math.abs(this.steerAngle) > 0.05
        ? (brake > 0.1 ? 0.84 : 0.91)
        : 1.0;
      const muFront = muBase * 1.18 * trailBrakeFrontBoost;
      const muRear = muBase * avgRearGripMul * (handbrake ? avgHbGripMul * 0.42 : 0.92 * liftOffRearRelease);

      const slipDenomF = this.hasFullOffroadCurve ? this.tireMaxSlipRad : Math.max(0.14, peakSlipRad * 1.15);
      const slipDenomR = this.hasFullOffroadCurve ? this.tireMaxSlipRad * 1.08 : Math.max(0.16, peakSlipRad * 1.35);

      // Front axle lateral force (in front-wheel steered frame!)
      const lf = this.wheelbase * (1 - this.weightDist);
      const lr = this.wheelbase * this.weightDist;
      const vLatF = vLat + this.yawRate * lf;
      const alphaF = this.steerAngle - Math.atan2(vLatF, absFwd + 1.3);
      const normSaF = Math.min(1.0, Math.abs(alphaF) / slipDenomF);
      const curveLatF = sampleCurve(this.tireLatCurve, normSaF);
      const fLatWheelF = Math.sign(alphaF) * loadFrontN * muFront * curveLatF;

      // Rear axle lateral force with smooth throttle-modulated powerslide balance
      const vLatR = vLat - this.yawRate * lr;
      const alphaR = -Math.atan2(vLatR, absFwd + 1.3);
      const normSaR = Math.min(1.0, Math.abs(alphaR) / slipDenomR);
      const curveLatR = sampleCurve(this.tireLatCurve, normSaR);
      const turnLoad = Math.min(1, Math.abs(this.steerAngle) / 0.15);
      // Only loosen rear grip when initiating into the corner; once countersteering / catching a slide, restore full rear bite!
      const initiatingTurn = Math.sign(this.steerAngle) !== Math.sign(bodySlipRad) || Math.abs(bodySlipRad) < 0.18;
      const powerSlideRelief = initiatingTurn && throttle > 0.55 && absFwd > 13
        ? 1.0 - turnLoad * (this.isAwd ? 0.22 : 0.26)
        : 1.0;
      const fLatRear = Math.sign(alphaR) * loadRearN * muRear * curveLatR * powerSlideRelief;

      // 4D. AWD Front-Pull Vectoring + Rear Drive & Crisp E-Brake Flick!
      let fDriveFront = 0;
      let fDriveRear = 0;
      let fLongBrake = 0;

      if (throttle > 0.01) {
        if (vFwd < -0.5) {
          fLongBrake += this.mass * this.maxBrakeDecel * throttle;
        } else {
          const tcsCap = 0.98 + (1 - (this.physicsSettings.TCSTargetNormSlipRatio ?? 0.8)) * 0.45;
          const maxLongF = this.isAwd ? loadFrontN * avgFricScale * this.tireLongAccelOffroad * 1.36 : 0;
          const maxLongR = loadRearN * avgFricScale * this.tireLongAccelOffroad * 1.36;
          // During slides, bias extra torque to the front AWD axle so pinning throttle pulls the nose out of corners!
          const dynamicRearSplit = this.isAwd
            ? Math.max(0.50, this.rearTorqueSplit - Math.min(0.18, Math.abs(bodySlipRad) * 0.35))
            : 1.0;
          fDriveFront = Math.min(totalDriveForceN * (1 - dynamicRearSplit), maxLongF * tcsCap);
          fDriveRear = Math.min(totalDriveForceN * dynamicRearSplit, maxLongR * tcsCap);
        }
      } else {
        fDriveRear = totalDriveForceN;
      }

      if (brake > 0.01) {
        if (vFwd > 0.8) {
          fLongBrake -= this.mass * this.maxBrakeDecel * 1.20 * brake * avgFricScale * this.tireLongBrakeOffroad;
        } else if (vFwd > -16.0) {
          fLongBrake -= this.mass * 8.8 * brake * avgFricScale;
        }
      }
      if (handbrake && absFwd > 0.4) {
        // Crisp rally e-brake: locks rear lateral grip to rotate the car without bogging forward momentum!
        fLongBrake -= Math.sign(vFwd) * loadRearN * avgFricScale * avgHbGripMul * 0.26;
      }

      // Project front-wheel lateral & AWD traction forces by actual steering angle `steerAngle`!
      const cosSteer = Math.cos(this.steerAngle);
      const sinSteer = Math.sin(this.steerAngle);
      const frontAxleLong = fDriveFront * cosSteer - fLatWheelF * sinSteer * 0.45;
      const frontAxleLat = fLatWheelF * cosSteer + fDriveFront * sinSteer;

      // Gravity along road slope + Aero Drag + Rolling Resistance
      const fSlopeLong = -this.mass * GRAVITY * Math.sin(slopePitch);
      const fSlopeLat = this.mass * GRAVITY * Math.sin(slopeRoll) * 0.45;
      const fAeroDrag = -Math.sign(vFwd) * this.aeroDragCoeff * vFwd * vFwd;
      const fRolling = -Math.tanh(vFwd / 2.5) * this.mass * GRAVITY * (avgLinearDrag * 0.62);

      const totalFLong = frontAxleLong + fDriveRear + fLongBrake + fSlopeLong + fAeroDrag + fRolling;
      const totalFLat = frontAxleLat + fLatRear + fSlopeLat;

      // Yaw Torque from Steered Front Axle (Grip + AWD Pull) & Rear Axle + Rally E-Brake / Trail-Brake Rotation!
      let yawTorque = lf * frontAxleLat - lr * fLatRear;
      if (handbrake && absFwd > 8.5 && effSteerCmd !== 0) {
        yawTorque += Math.sign(effSteerCmd) * this.yawInertia * 2.25 * Math.max(0.25, 1.0 - Math.abs(bodySlipRad) * 1.25);
      } else if (brake > 0.12 && absFwd > 14.0 && Math.abs(effSteerCmd) > 0.15 && Math.abs(bodySlipRad) < 0.30) {
        // Subtle trail-brake rotation tucking the nose cleanly into the apex
        yawTorque += effSteerCmd * brake * this.yawInertia * 0.85;
      }

      // Progressive Off-Road Stability Management (STM):
      // Crisp, zero-slop turn-in up to ~26° drift; smooth progressive catch at 26°–36° so powerslides hold sweet angle and slingshot out!
      const stabSpeed = (this.physicsSettings.StabilityManageSpeed ?? 30.0) * (this.surface?.tcStabilitySpeedMul ?? 0.667);
      const stmBlend = THREE.MathUtils.clamp(absFwd / Math.max(8, stabSpeed), 0, 1);
      const yawDamp = (effSteerCmd === 0 && Math.abs(bodySlipRad) < 0.14) ? 0.92 : 0.54;
      yawTorque -= this.yawRate * this.yawInertia * (yawDamp + 0.38 * stmBlend);
      const stmSlipLimit = this.isAwd ? 0.44 : 0.38;
      if (Math.abs(bodySlipRad) > stmSlipLimit && Math.sign(this.yawRate) === -Math.sign(bodySlipRad)) {
        yawTorque += Math.sign(bodySlipRad) * (Math.abs(bodySlipRad) - stmSlipLimit) * this.yawInertia * 11.2;
      }

      // Integrate Rigid Body Linear & Angular Velocities
      const aLong = totalFLong / this.mass;
      const aLat = totalFLat / this.mass;
      const prevLongG = this.longG;
      const prevLatG = this.latG;
      this.longG = prevLongG + (THREE.MathUtils.clamp(aLong / GRAVITY, -1.8, 1.8) - prevLongG) * Math.min(1, 13 * h);
      this.latG = prevLatG + (THREE.MathUtils.clamp(aLat / GRAVITY, -1.8, 1.8) - prevLatG) * Math.min(1, 13 * h);

      const axWorld = _fwd.x * aLong + _right.x * aLat;
      const azWorld = _fwd.z * aLong + _right.z * aLat;
      this.velocity.x += axWorld * h;
      this.velocity.z += azWorld * h;

      // Stop micro-creep when parked
      if (throttle < 0.02 && brake < 0.02 && Math.hypot(this.velocity.x, this.velocity.z) < 0.35) {
        const stopDamp = Math.exp(-9 * h);
        this.velocity.x *= stopDamp;
        this.velocity.z *= stopDamp;
      }

      // Integrate Yaw
      const yawAcc = yawTorque / this.yawInertia;
      this.yawRate = THREE.MathUtils.clamp(this.yawRate + yawAcc * h, -2.6, 2.6);
      if (absFwd < 1.2) this.yawRate *= Math.exp(-8 * h);
      this.yaw += this.yawRate * h;

      // Launch upward over jump crests cleanly!
      const crestVy = Math.sin(slopePitch) * vFwd;
      if (crestVy > this.velocity.y + 1.2 && vFwd > 18) {
        this.velocity.y = THREE.MathUtils.lerp(this.velocity.y, crestVy * 0.78, Math.min(1, 8 * h));
      }

      // Recompute telemetry slip ratio
      const newFwd = this.velocity.x * Math.sin(this.yaw) + this.velocity.z * Math.cos(this.yaw);
      const newLat = this.velocity.x * Math.cos(this.yaw) - this.velocity.z * Math.sin(this.yaw);
      const speedMag = Math.hypot(newFwd, newLat);
      const latSlip = speedMag > 3.5 ? Math.min(1, Math.abs(newLat) / Math.max(4.5, speedMag)) : 0;
      const accelSlip = throttle > 0.75 && Math.abs(newFwd) < 12 ? 0.35 : 0;
      this.slipRatio = Math.min(1, latSlip * 1.45 + (handbrake && speedMag > 5 ? 0.55 : 0) + accelSlip);
    } else {
      // Airborne aero drag + mid-air throttle/brake wheel-gyro pitch trim for butter-smooth dune landings!
      this.velocity.x *= Math.exp(-0.04 * h);
      this.velocity.z *= Math.exp(-0.04 * h);
      this.yaw += (this.yawRate * 0.35 + effSteerCmd * 0.22) * h;
      this.yawRate *= Math.exp(-2.2 * h);
      this.longG *= Math.exp(-6 * h);
      this.latG *= Math.exp(-6 * h);
      const gyroTrim = (throttle - brake) * 0.08;
      const airPitchTarget = THREE.MathUtils.clamp(-this.velocity.y * 0.018 - gyroTrim, -0.28, 0.28);
      this.pitch += (airPitchTarget - this.pitch) * Math.min(1, 2.8 * h);
      this.roll *= Math.exp(-2.2 * h);
      this.slipRatio = 0;
    }

    // 5. Integrate position & resolve collisions.
    this.position.addScaledVector(this.velocity, h);

    this.lastWallHitSpeed = 0;
    for (let i = 0; i < this.terrain.obstacles.length; i++) {
      const ob = this.terrain.obstacles[i];
      const dx = this.position.x - ob.x;
      const dz = this.position.z - ob.z;
      const minD = this.collisionRadius + ob.radius;
      const d2 = dx * dx + dz * dz;
      if (d2 < minD * minD && d2 > 1e-6) {
        const d = Math.sqrt(d2);
        const nx = dx / d;
        const nz = dz / d;
        this.position.x = ob.x + nx * minD;
        this.position.z = ob.z + nz * minD;
        const vn = this.velocity.x * nx + this.velocity.z * nz;
        if (vn < 0) {
          this.lastWallHitSpeed = Math.max(this.lastWallHitSpeed, -vn);
          this.velocity.x -= 1.28 * vn * nx;
          this.velocity.z -= 1.28 * vn * nz;
          this.velocity.x *= 0.80;
          this.velocity.z *= 0.80;
        }
      }
    }

    // Soft outer heightmap boundary clamp
    const b = this.terrain.bounds;
    const margin = 16;
    this.position.x = THREE.MathUtils.clamp(this.position.x, b.minX + margin, b.maxX - margin);
    this.position.z = THREE.MathUtils.clamp(this.position.z, b.minZ + margin, b.maxZ - margin);

    // 6. Final telemetry & wheel rotation + authentic surfaceTypes.xml dust patina timing!
    const fsy = Math.sin(this.yaw);
    const fcy = Math.cos(this.yaw);
    this.speed = this.velocity.x * fsy + this.velocity.z * fcy;
    this.lateralSpeed = this.velocity.x * fcy - this.velocity.z * fsy;
    this.speedKmh = Math.abs(this.speed) * 3.6;
    this.reversing = this.speed < -0.6 && brake > 0.1 && throttle < 0.1;

    const omega = (this.speed / this.wheelRadius) * (handbrake ? 0.15 : 1.0);
    for (const w of this.wheels) {
      const spinVel = w.driven && throttle > 0.5 && !w.grounded ? omega * 1.4 + 28 : omega;
      w.spin = (w.spin + spinVel * h) % (Math.PI * 2);
    }

    // Real surfaceTypes.xml FullChangeDustTime (builds rich Baja red-earth mud splatter; creek washes clean!)
    if (this.groundedCount > 0 && this.speedKmh > 15) {
      if (this.surface?.id === "water") {
        this.dirtiness = Math.max(0.03, this.dirtiness - h * 0.45);
      } else {
        const tDust = Math.max(18, Math.abs(this.surface?.dustBuildTimeSec ?? 60.0) * 0.42);
        this.dirtiness = Math.min(1.0, this.dirtiness + (h / tDust) * (this.speedKmh / 115) * (1 + this.slipRatio * 2.2));
      }
    }
    this.dirtUniform.value = this.dirtiness;

    // Thermal brake rotor glow: heats up rapidly under high-speed braking, cools with airflow & instant quench in creek water!
    const coolingRate = this.surface?.id === "water" ? 3.2 : (0.55 + this.speedKmh * 0.008);
    if (brake > 0.15 && this.speedKmh > 38 && this.groundedCount > 0) {
      this.brakeDiscTemp = Math.min(1.0, this.brakeDiscTemp + h * brake * (this.speedKmh / 95) * 1.85);
    } else {
      this.brakeDiscTemp = Math.max(0.0, this.brakeDiscTemp - h * coolingRate);
    }

    // Overrun / anti-lag exhaust backfire trigger on high-RPM throttle lift-off, downshift, or rev-limiter bounce!
    this.justBackfired = false;
    if (this._backfireCooldown > 0) this._backfireCooldown = Math.max(0, this._backfireCooldown - h);
    const hardLiftOff = this._prevThrottleForBackfire > 0.65 && throttle < 0.15 && this.rpm > this.redlineRpm * 0.66 && this.speedKmh > 45;
    const revLimiterPop = throttle > 0.85 && this.rpm >= this.maxRpm * 0.975;
    if ((this.justShifted || hardLiftOff || revLimiterPop) && this._backfireCooldown <= 0) {
      this.justBackfired = true;
      this._backfireCooldown = revLimiterPop ? 0.14 : 0.28;
    }
    this._prevThrottleForBackfire = throttle;

    this.syncVisuals();
  }

  static resolveCarCollision(a, b, outImpact = null) {
    const dx = b.position.x - a.position.x;
    const dz = b.position.z - a.position.z;
    const dy = Math.abs(b.position.y - a.position.y);
    if (dy > 2.3) return false;
    const minD = a.collisionRadius + b.collisionRadius;
    const d2 = dx * dx + dz * dz;
    if (d2 >= minD * minD || d2 < 1e-6) return false;

    const d = Math.sqrt(d2);
    const nx = dx / d;
    const nz = dz / d;
    const totalMass = a.mass + b.mass;
    const shareA = b.mass / totalMass;
    const shareB = a.mass / totalMass;

    // Separate overlapping chassis weighted by inverse mass
    const overlap = (minD - d) * 1.04;
    a.position.x -= nx * overlap * shareA;
    a.position.z -= nz * overlap * shareA;
    b.position.x += nx * overlap * shareB;
    b.position.z += nz * overlap * shareB;

    const rvx = b.velocity.x - a.velocity.x;
    const rvz = b.velocity.z - a.velocity.z;
    const relNormal = rvx * nx + rvz * nz;

    // Tangential door-to-door metal scrape velocity
    const tx = -nz;
    const tz = nx;
    const relTangent = rvx * tx + rvz * tz;

    let normalImpulse = 0;
    if (relNormal < 0) {
      const restitution = 0.56; // Punchy rigid-body steel roll-cage rebound!
      const j = -(1 + restitution) * relNormal / (1 / a.mass + 1 / b.mass);
      normalImpulse = j / (totalMass * 0.5);
      a.velocity.x -= (j / a.mass) * nx;
      a.velocity.z -= (j / a.mass) * nz;
      b.velocity.x += (j / b.mass) * nx;
      b.velocity.z += (j / b.mass) * nz;

      // Tangential friction & realistic PIT-maneuver / corner-rub yaw torque!
      const jTan = THREE.MathUtils.clamp(-relTangent * 0.22 * (totalMass * 0.5), -j * 0.42, j * 0.42);
      a.velocity.x -= (jTan / a.mass) * tx;
      a.velocity.z -= (jTan / a.mass) * tz;
      b.velocity.x += (jTan / b.mass) * tx;
      b.velocity.z += (jTan / b.mass) * tz;

      // Lever arm from vehicle center along heading to contact point
      const cpX = (a.position.x + b.position.x) * 0.5;
      const cpZ = (a.position.z + b.position.z) * 0.5;
      const armAx = cpX - a.position.x, armAz = cpZ - a.position.z;
      const armBx = cpX - b.position.x, armBz = cpZ - b.position.z;
      const torqueA = (armAz * (-j * nx) - armAx * (-j * nz)) * 0.35;
      const torqueB = (armBz * (j * nx) - armBx * (j * nz)) * 0.35;
      a.yawRate = THREE.MathUtils.clamp(a.yawRate + torqueA / a.yawInertia, -2.6, 2.6);
      b.yawRate = THREE.MathUtils.clamp(b.yawRate + torqueB / b.yawInertia, -2.6, 2.6);

      // Chassis body roll jolt + cumulative cosmetic fender denting & paint scrapes!
      const severity = THREE.MathUtils.clamp((-relNormal + Math.abs(relTangent) * 0.35) / 18.0, 0.05, 1.0);
      const rollKick = severity * 0.16;
      a.roll = THREE.MathUtils.clamp(a.roll - (nx * Math.cos(a.yaw) - nz * Math.sin(a.yaw)) * rollKick, -0.35, 0.35);
      b.roll = THREE.MathUtils.clamp(b.roll + (nx * Math.cos(b.yaw) - nz * Math.sin(b.yaw)) * rollKick, -0.35, 0.35);
      a.bodyDamage = Math.min(1.0, (a.bodyDamage || 0) + severity * 0.24);
      b.bodyDamage = Math.min(1.0, (b.bodyDamage || 0) + severity * 0.24);
      if (a.damageUniform) a.damageUniform.value = a.bodyDamage;
      if (b.damageUniform) b.damageUniform.value = b.bodyDamage;
    } else if (Math.abs(relTangent) > 3.5) {
      // Pure side-by-side door grinding!
      const rub = Math.min(0.45, Math.abs(relTangent) / 28.0);
      a.bodyDamage = Math.min(1.0, (a.bodyDamage || 0) + rub * 0.04);
      b.bodyDamage = Math.min(1.0, (b.bodyDamage || 0) + rub * 0.04);
      if (a.damageUniform) a.damageUniform.value = a.bodyDamage;
      if (b.damageUniform) b.damageUniform.value = b.bodyDamage;
    }

    if (outImpact) {
      outImpact.x = (a.position.x + b.position.x) * 0.5;
      outImpact.y = Math.max(a.position.y, b.position.y) + 0.72;
      outImpact.z = (a.position.z + b.position.z) * 0.5;
      outImpact.nx = nx;
      outImpact.nz = nz;
      outImpact.normalSpeed = Math.max(0, -relNormal);
      outImpact.scrapeSpeed = Math.abs(relTangent);
      outImpact.severity = THREE.MathUtils.clamp((Math.max(0, -relNormal) + Math.abs(relTangent) * 0.45) / 16.0, 0, 1);
      outImpact.normalImpulse = normalImpulse;
    }
    return true;
  }

  syncVisuals() {
    if (!this.root) return;
    this.root.position.copy(this.position);

    _qYaw.setFromAxisAngle(UP, this.yaw);
    _qPitch.setFromAxisAngle(AXIS_X, this.pitch);
    _qRoll.setFromAxisAngle(AXIS_Z, this.roll + (this.revRockRoll || 0));
    this.quat.copy(_qYaw).multiply(_qPitch).multiply(_qRoll);
    this.root.quaternion.copy(this.quat);

    for (const w of this.wheels) {
      const node = this.wheelNodes[w.key];
      if (node) {
        if (w.restNodeY !== undefined) node.position.y = w.restNodeY + w.compression;
        node.rotation.order = "YXZ";
        node.rotation.y = w.steer ? this.steerAngle : 0;
        node.rotation.x = w.spin;
      }
      // Red brake calipers travel with suspension & steer with front wheels, WITHOUT spinning!
      const cal = this.caliperNodes[w.key];
      if (cal) {
        if (w.restCaliperY !== undefined) cal.position.y = w.restCaliperY + w.compression;
        cal.rotation.order = "YXZ";
        cal.rotation.y = w.steer ? this.steerAngle : 0;
        cal.rotation.x = 0;
      }
    }

    if (this.suspensionLinks) {
      for (let i = 0; i < this.suspensionLinks.length; i++) {
        const lk = this.suspensionLinks[i];
        const comp = lk.wheel.compression || 0;
        lk.armPivot.rotation.z = lk.sideSign * Math.atan2(comp, 0.44);
        lk.strutMesh.position.y = lk.baseStrutY + comp * 0.55;
        lk.strutMesh.scale.y = Math.max(0.55, 1.0 - comp * 0.65);
      }
    }

    const isRev = !!this.reversing;
    const brakeGlow = isRev ? 1.85 : (this.braking ? 2.65 : 0.35);
    for (const m of this.taillightMats) {
      if (m.emissiveIntensity !== undefined) m.emissiveIntensity = brakeGlow;
    }
    const spOpacity = isRev ? 0.55 : (this.braking ? 0.68 : 0.14);
    const spScale = isRev ? 0.36 : (this.braking ? 0.44 : 0.20);
    const spHex = isRev ? 0xfff5e8 : 0xff1610;
    for (const sp of this.brakeSprites) {
      sp.material.color.setHex(spHex);
      sp.material.opacity = spOpacity;
      sp.scale.set(spScale, spScale, 1);
    }

    // Glowing cherry-red brake discs under sustained corner braking!
    if (this.rotorMats.length > 0) {
      const heat = Math.max(0, this.brakeDiscTemp || 0);
      const rotorGlow = heat > 0.12 ? Math.pow((heat - 0.12) / 0.88, 1.35) * 2.85 : 0.0;
      for (const rm of this.rotorMats) {
        if (rm.emissiveIntensity !== undefined) rm.emissiveIntensity = rotorGlow;
      }
    }

    // Brighten rally headlights, front LED halos & projected 22m dirt headlight beam pool!
    if (this.headlightMats.length > 0) {
      const hlGlow = this.headlightsOn ? 2.65 : 0.28;
      for (const hm of this.headlightMats) {
        if (hm.emissiveIntensity !== undefined) hm.emissiveIntensity = hlGlow;
      }
    }
    if (this.headlightSprites.length > 0) {
      const hsOp = this.headlightsOn ? 0.62 : 0.0;
      for (const hs of this.headlightSprites) {
        hs.material.opacity = hsOp;
      }
    }
    if (this.beamMesh && this.terrain) {
      if (this.headlightsOn && this.groundedCount > 0) {
        const sy = Math.sin(this.yaw);
        const cy = Math.cos(this.yaw);
        const bx = this.position.x + sy * 12.8;
        const bz = this.position.z + cy * 12.8;
        const bGround = this.terrain.sampleAt(bx, bz);
        this.terrain.normalAt(bx, bz, _nrm);
        this.beamMesh.visible = true;
        this.beamMesh.position.set(bx, bGround.y + 0.11, bz);
        _qAlign.setFromUnitVectors(UP, _nrm);
        this.beamMesh.quaternion.copy(_qAlign).multiply(_qYaw);
        this.beamMesh.material.opacity = 0.34;
      } else {
        this.beamMesh.visible = false;
      }
    }

    if (this.paintMats.length > 0) {
      const d = this.dirtiness * 0.28;
      for (const pm of this.paintMats) {
        if (pm.clearcoat !== undefined) {
          pm.clearcoat = 1.0 - d * 1.4;
          pm.clearcoatRoughness = 0.08 + d * 0.7;
          pm.roughness = (pm.userData.baseRoughness ?? 0.25) + d * 0.65;
        }
      }
    }

    if (this.shadowMesh && this.terrain) {
      const groundInfo = this.terrain.sampleAt(this.position.x, this.position.z);
      const heightAbove = Math.max(0, this.position.y - groundInfo.y);
      this.terrain.normalAt(this.position.x, this.position.z, _nrm);
      this.shadowMesh.position.set(this.position.x, groundInfo.y + 0.07, this.position.z);
      _qAlign.setFromUnitVectors(UP, _nrm);
      this.shadowMesh.quaternion.copy(_qAlign).multiply(_qYaw);
      const airScale = 1 + Math.min(0.65, heightAbove * 0.14);
      this.shadowMesh.scale.set(airScale, 1, airScale);
      this.shadowMesh.material.opacity = THREE.MathUtils.clamp(0.76 - heightAbove * 0.14, 0.12, 0.76);
    }
  }
}
