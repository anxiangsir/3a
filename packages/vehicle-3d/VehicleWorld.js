// Authentic Forza Horizon 5 3D Vehicle Racing World Orchestrator:
// Connects real decoded FH5 heightmap & Route1151 spline, real gamedb.sqlite 4-wheel physics,
// real CameraSettings.ini + CameraPhysics.xml chase & cockpit camera, real RacingAI.xml Drivatars,
// real EngineSynth decoded WAV multi-RPM audio, TimeOfDay.xml Filmic/LUT + weather post-processing,
// smooth 60Hz ring-buffer Time Rewind (Backspace / Y), and OffroadDestructibles!
import * as THREE from "three";
import { EventBus, TimeScaleStack, Input, DebugBridge } from "../core/index.js";
import { GamepadBridge } from "../core/GamepadBridge.js";
import { OpenWorldStage } from "./OpenWorldStage.js";
import { TerrainSurface } from "./TerrainSurface.js";
import { VehiclePhysics } from "./VehiclePhysics.js";
import { ChaseCamera } from "./ChaseCamera.js";
import { RaceDirector } from "./RaceDirector.js";
import { AiRacer } from "./AiRacer.js";
import { OffroadVfx } from "./OffroadVfx.js";
import { EngineAudio } from "./EngineAudio.js";
import { DrivingLine } from "./DrivingLine.js";
import { VehicleRewindBuffer } from "./VehicleRewindBuffer.js";
import { OffroadDestructibles } from "./OffroadDestructibles.js";

export const WEATHER_PRESETS = {
  midday: {
    label: "荒野正午",
    weatherMode: "clear",
    headlights: false,
    gripMul: 1.0,
    rainLens: 0.0,
    sandHaze: 0.0,
    sunDirection: [-0.46, -0.72, -0.52],
    sunColor: 0xfff0d4,
    sunIntensity: 3.85,
    hemiSky: 0x7cb8ff,
    hemiGround: 0x995830,
    hemiIntensity: 0.56,
    fillColor: 0x6f9fd8,
    fillIntensity: 0.34,
    fogColor: 0xd0b89c,
    fogDensity: 0.00054,
    exposure: 1.04,
    envIntensity: 0.86,
    backgroundIntensity: 0.96,
    sunHaloColor: 0xffebc2,
    sunHaloOpacity: 0.48,
    sunHaloSize: 360,
    bloomStrength: 0.16,
    bloomThreshold: 1.24,
    bloomRadius: 0.45,
    lutStrength: 0.32,
    vignettePower: 0.18,
    dustSunTint: 0xffe4bc,
    dustShadowTint: 0x8a5f3e,
    atmosphere: {
      rayleighColor: 0x99b8dc,
      mieColor: 0xffdfad,
      dustColor: 0xd9be9e,
      density: 0.00056,
      heightFalloff: 0.011,
      baseHeight: 82.0,
      mieStrength: 0.42,
    },
  },
  sunset: {
    label: "黄金日落",
    weatherMode: "clear",
    headlights: true,
    gripMul: 1.0,
    rainLens: 0.0,
    sandHaze: 0.0,
    sunDirection: [-0.82, -0.22, -0.53],
    sunColor: 0xff7826,
    sunIntensity: 4.5,
    hemiSky: 0xff8e4c,
    hemiGround: 0x421a0f,
    hemiIntensity: 0.44,
    fillColor: 0x455ea6,
    fillIntensity: 0.42,
    fogColor: 0xbd6540,
    fogDensity: 0.00084,
    exposure: 1.04,
    envIntensity: 0.60,
    backgroundIntensity: 0.88,
    sunHaloColor: 0xff8832,
    sunHaloOpacity: 0.82,
    sunHaloSize: 520,
    bloomStrength: 0.24,
    bloomThreshold: 1.12,
    bloomRadius: 0.54,
    lutStrength: 0.44,
    vignettePower: 0.24,
    dustSunTint: 0xffa452,
    dustShadowTint: 0x633528,
    atmosphere: {
      rayleighColor: 0x6b6c94,
      mieColor: 0xff8b3d,
      dustColor: 0xc26e45,
      density: 0.00086,
      heightFalloff: 0.014,
      baseHeight: 82.0,
      mieStrength: 0.78,
    },
  },
  sandstorm: {
    label: "狂沙风暴",
    weatherMode: "sandstorm",
    headlights: true,
    gripMul: 0.94,
    rainLens: 0.0,
    sandHaze: 0.42,
    sunDirection: [-0.62, -0.34, -0.68],
    sunColor: 0xff9b42,
    sunIntensity: 2.65,
    hemiSky: 0xd9965b,
    hemiGround: 0x6e3b1e,
    hemiIntensity: 0.64,
    fillColor: 0xc47e48,
    fillIntensity: 0.40,
    fogColor: 0xc9854c,
    fogDensity: 0.0017,
    exposure: 1.02,
    envIntensity: 0.58,
    backgroundIntensity: 0.65,
    sunHaloColor: 0xffa048,
    sunHaloOpacity: 0.65,
    sunHaloSize: 640,
    bloomStrength: 0.20,
    bloomThreshold: 1.18,
    bloomRadius: 0.52,
    lutStrength: 0.38,
    vignettePower: 0.24,
    dustSunTint: 0xf5ab64,
    dustShadowTint: 0x87512c,
    atmosphere: {
      rayleighColor: 0xc98b55,
      mieColor: 0xffaa58,
      dustColor: 0xd48d50,
      density: 0.0016,
      heightFalloff: 0.008,
      baseHeight: 92.0,
      mieStrength: 0.72,
    },
  },
  rain: {
    label: "峡谷阵雨",
    weatherMode: "rain",
    headlights: true,
    gripMul: 0.88,
    rainLens: 0.85,
    sandHaze: 0.0,
    sunDirection: [-0.38, -0.64, -0.66],
    sunColor: 0x9ec0e6,
    sunIntensity: 1.75,
    hemiSky: 0x5c7899,
    hemiGround: 0x2c2826,
    hemiIntensity: 0.68,
    fillColor: 0x5a7ca8,
    fillIntensity: 0.45,
    fogColor: 0x5c6e82,
    fogDensity: 0.0019,
    exposure: 1.02,
    envIntensity: 0.64,
    backgroundIntensity: 0.62,
    sunHaloColor: 0xa8c8eb,
    sunHaloOpacity: 0.18,
    sunHaloSize: 320,
    bloomStrength: 0.22,
    bloomThreshold: 1.08,
    bloomRadius: 0.50,
    lutStrength: 0.22,
    vignettePower: 0.24,
    dustSunTint: 0xc8d8e8,
    dustShadowTint: 0x4c5866,
    atmosphere: {
      rayleighColor: 0x586d85,
      mieColor: 0x9bb8d4,
      dustColor: 0x627385,
      density: 0.0018,
      heightFalloff: 0.008,
      baseHeight: 88.0,
      mieStrength: 0.28,
    },
  },
};

export const WEATHER_KEYS = ["midday", "sunset", "sandstorm", "rain"];

export class VehicleWorld {
  constructor(container, opts = {}) {
    this.events = opts.events || new EventBus();
    this.timeScale = opts.timeScale || new TimeScaleStack();
    this._ownsDebug = !opts.debug;
    this.debug = opts.debug || new DebugBridge();
    this.fh5Db = opts.fh5Db || null;

    this.stage = new OpenWorldStage(container, {
      mobile: opts.mobile,
      fov: this.fh5Db?.camera?.followLow?.FOV ?? opts.fov ?? 48.5,
      shadowRadius: opts.shadowRadius ?? 78,
      fh5TimeOfDay: this.fh5Db?.timeOfDay || null,
    });
    this.scene = this.stage.scene;
    this.stage.scene.add(this.stage.camera); // Needed so camera-attached 3D cockpit rig renders cleanly!

    this.input = new Input(this.stage.dom, {
      pointerLock: false,
      preventKeys: ["Space", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"],
    });
    // Authentic Forza Horizon controller layout: RT=Throttle, LT=Brake/Reverse, A=Handbrake, Y=Rewind, RB=Camera!
    this.gamepad = new GamepadBridge(this.input, {
      buttonMap: {
        0: "Space",     // A / Cross -> Handbrake Drift
        1: "KeyB",      // B / Circle
        2: "KeyV",      // X / Square -> Cycle Weather
        3: "KeyY",      // Y / Triangle -> Rewind!
        4: "KeyR",      // LB / L1 -> Respawn
        5: "KeyC",      // RB / R1 -> Cycle Camera (incl. Cockpit)
        6: "KeyS",      // LT / L2 -> Brake / Reverse
        7: "KeyW",      // RT / R2 -> Throttle
      },
    });
    this.audio = new EngineAudio();
    if (opts.audioDb) this.audio.setAudioDb(opts.audioDb);
    this.vfx = new OffroadVfx(this.stage.scene);
    this.stage.attachVolumetricVfx?.(this.vfx);
    this._drawBufSize = new THREE.Vector2(1280, 720);
    this._syncVfxDepthBinding();
    this.drivingLine = new DrivingLine(this.stage.scene);
    this.destructibles = new OffroadDestructibles(this.stage.scene);
    this.rewindBuffer = new VehicleRewindBuffer({ maxSeconds: 5.0, hz: 60, maxVehicles: 8 });

    this.terrain = null;
    this.terrainMesh = null;
    this.director = null;
    this.cameraRig = null;
    this.playerVehicle = null;
    this.aiRacers = [];
    this.allVehicles = [];
    this.aiDifficulty = opts.aiDifficulty || "expert";
    this.weatherKey = "midday";
    this.autoPopulateDestructibles = opts.autoPopulateDestructibles ?? true;
    this.paused = false;
    this._raf = 0;
    this._lastTime = 0;
    this._onHudUpdate = opts.onHudUpdate || null;
    this._onFrameUpdate = opts.onFrameUpdate || null;
    this._worldPropsGroup = null;
    this._impactScratch = { x: 0, y: 0, z: 0, nx: 0, nz: 0, normalSpeed: 0, scrapeSpeed: 0, severity: 0, normalImpulse: 0 };
    this._autoRewindRemaining = 0;
    this._rubSkillCooldown = 0;
    this._initialTrackData = null;
    this._initialTrackOpts = null;
    this._initialEntriesFactory = null;

    this._unlock = () => this.audio.unlock();
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this._unlock, { once: true });
      window.addEventListener("pointerdown", this._unlock, { once: true });
    }

    this.events.on("race:countdown", () => this.audio.playBeep(587, 0.12));
    this.events.on("race:go", () => this.audio.playBeep(988, 0.24));
    this.events.on("race:checkpoint", () => this.audio.playCheckpoint());
    this.events.on("race:lap", () => this.audio.playCheckpoint());
    this.events.on("race:skill", ({ multiplier }) => this.audio.playSkillTick(multiplier));
    this.events.on("race:skillBank", () => this.audio.playSkillBank());
    this.events.on("race:skillBreak", () => this.audio.playSkillBreak());

    this._installDebugBridge();
  }

  _syncVfxDepthBinding() {
    if (!this.vfx || !this.stage) return;
    const sz = this.stage.getDrawingBufferSize?.(this._drawBufSize) || this._drawBufSize;
    const depthTex = this.stage.gtaoEnabled ? this.stage.sceneDepthTexture : null;
    this.vfx.bindDepthBuffer(depthTex, this.stage.camera, sz.x, sz.y);
  }

  _installDebugBridge() {
    const snapshotState = () => ({
      ready: !!(this.terrain && this.playerVehicle),
      rewinding: this.rewindBuffer.rewinding,
      rewindAvailableSec: Number(this.rewindBuffer.availableSeconds.toFixed(2)),
      weather: this.weatherKey,
      cameraMode: this.cameraRig?.mode || "chaseNear",
      player: this.playerVehicle ? {
        x: Number(this.playerVehicle.position.x.toFixed(3)),
        y: Number(this.playerVehicle.position.y.toFixed(3)),
        z: Number(this.playerVehicle.position.z.toFixed(3)),
        speedKmh: Number(this.playerVehicle.speedKmh.toFixed(2)),
        gear: this.playerVehicle.gear,
        rpm: Math.round(this.playerVehicle.rpm),
        driftAngle: Number(this.playerVehicle.driftAngle.toFixed(3)),
        brakeDiscTemp: Number((this.playerVehicle.brakeDiscTemp || 0).toFixed(2)),
        bodyDamage: Number((this.playerVehicle.bodyDamage || 0).toFixed(2)),
      } : null,
      race: this.director?.getPlayerState() || null,
    });

    this.debug.attach({
      isReady: () => !!(this.terrain && this.playerVehicle),
      state: snapshotState,
      step: (dt) => this.step(dt),
      render: () => this._presentFrame(),
      setKey: (code, isDown) => (isDown ? this.input.down(code) : this.input.up(code)),
      clearInput: () => this.input.reset(),
      // Restarts the race from the grid: vehicles, AI, skill chain, destructibles and rewind history.
      // Weather and camera mode are settings and persist.
      reset: () => {
        this._latchImmediateRace();
        this.rewindBuffer.clear();
        this._autoRewindRemaining = 0;
        this._rubSkillCooldown = 0;
        this.vfx.clearSkids();
        for (const it of this.destructibles.items) {
          if (it.broken) this.destructibles.restoreProp(it);
        }
        for (const v of this.allVehicles) {
          v.bodyDamage = 0;
          if (v.damageUniform) v.damageUniform.value = 0;
        }
        for (const ai of this.aiRacers) ai.reset();
        if (this.director && this._gridBackup) {
          this.director.setupGrid(this._gridBackup);
          if (this._forceImmediateRace) this.director.state = "racing";
        }
        if (this.playerVehicle && this.cameraRig) {
          this.cameraRig.snap(this.playerVehicle);
        }
      },
      startLoop: () => this.start(),
      stopLoop: () => this.stop(),
    }).extend({
      world: this,
      engine: {
        stopLoop: () => this.stop(),
        startLoop: () => this.start(),
        step: (dt) => this.step(dt),
      },
      setCamera: (mode) => this.cameraRig?.setMode(mode),
      setWeather: (key) => this.setWeatherPreset(key),
      rewind: (sec = 3.0) => this.rewind(sec),
      respawn: () => {
        const pr = this.director?.racers.find((r) => r.isPlayer);
        if (pr) this.director.respawnRacer(pr);
      },
      telemetry: () => ({
        speedKmh: Math.round(this.playerVehicle?.speedKmh ?? 0),
        gear: this.playerVehicle?.gear ?? 1,
        rpm: Math.round(this.playerVehicle?.rpm ?? 0),
        longG: Number((this.playerVehicle?.longG ?? 0).toFixed(2)),
        latG: Number((this.playerVehicle?.latG ?? 0).toFixed(2)),
        surface: this.playerVehicle?.surface?.fh5Name ?? "unknown",
        weather: this.weatherKey,
        rewindSec: Number(this.rewindBuffer.availableSeconds.toFixed(1)),
        race: this.director?.getPlayerState(),
      }),
    }).install();
  }

  loadTrack(trackData, {
    heightmapFloat32 = null,
    groundTexture = null,
    terrainPbr = null,
    waterTextures = null,
    terrainSegments = 240,
    populateDestructibles = this.autoPopulateDestructibles,
  } = {}) {
    if (this.terrainMesh) {
      this.stage.scene.remove(this.terrainMesh);
      this.terrainMesh.traverse?.((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) m?.dispose?.();
        }
      });
    }
    if (this.director) {
      this.stage.scene.remove(this.director.gateGroup);
      this.director.gateGroup.traverse?.((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          o.material?.map?.dispose?.();
          o.material?.dispose?.();
        }
      });
    }
    if (this.cameraRig) {
      this.cameraRig.dispose?.();
    }
    this.destructibles.clear();
    this.rewindBuffer.clear();

    this.terrain = new TerrainSurface(trackData, {
      heightmapFloat32,
      fh5Surfaces: this.fh5Db?.surfaces || null,
    });
    this.terrainMesh = this.terrain.buildTerrainMesh({
      segments: terrainSegments,
      groundTexture,
      terrainPbr,
      waterTextures,
      atmosphereUniforms: this.stage.atmosphereUniforms,
    });
    this.stage.scene.add(this.terrainMesh);

    this.director = new RaceDirector(this.terrain, trackData, this.events);
    this.stage.scene.add(this.director.gateGroup);

    this.cameraRig = new ChaseCamera(this.stage.camera, this.terrain, this.fh5Db?.camera || null);
    this.cameraRig.rainActive = WEATHER_PRESETS[this.weatherKey]?.weatherMode === "rain";
    this.drivingLine.setTerrain(this.terrain);
    this.vfx.clearSkids();

    if (populateDestructibles) {
      this.destructibles.populateTrackSideProps(this.terrain, {
        includeFences: true,
        includeCacti: !heightmapFloat32, // Procedural tracks also get procedural saguaro cacti!
        includeSigns: true,
      });
    }
  }

  setPropsGroup(group) {
    if (this._worldPropsGroup) this.stage.scene.remove(this._worldPropsGroup);
    this._worldPropsGroup = group;
    if (group) this.stage.scene.add(group);
  }

  /** Applies one of `midday`, `sunset`, `sandstorm`, `rain` (or custom preset object) across sky, VFX, headlights & wipers! */
  setWeatherPreset(keyOrPreset) {
    const preset = typeof keyOrPreset === "string"
      ? (WEATHER_PRESETS[keyOrPreset] || WEATHER_PRESETS.midday)
      : keyOrPreset;
    if (typeof keyOrPreset === "string") this.weatherKey = keyOrPreset;

    this.stage.applyLightingPreset(preset);
    this.stage.setWeatherEffects({
      rainLens: preset.rainLens ?? 0,
      sandHaze: preset.sandHaze ?? 0,
    });
    this.vfx.setLightingTint(preset.dustSunTint ?? 0xffe4bc, preset.dustShadowTint ?? 0x8a5f3e, this.stage.sunDir);
    this.vfx.setWeatherMode(preset.weatherMode || "clear");
    if (this.cameraRig) {
      this.cameraRig.rainActive = preset.weatherMode === "rain";
    }
    const hlOn = !!preset.headlights;
    const gripMul = preset.gripMul ?? 1.0;
    for (let i = 0; i < this.allVehicles.length; i++) {
      this.allVehicles[i].headlightsOn = hlOn;
      this.allVehicles[i].weatherGripScale = gripMul;
      this.allVehicles[i].syncVisuals();
    }
    this.events.emit("weather:changed", { weather: this.weatherKey, label: preset.label || this.weatherKey });
    if (this.paused) this.stage.render();
    return preset;
  }

  cycleWeatherPreset() {
    const idx = WEATHER_KEYS.indexOf(this.weatherKey);
    const nextKey = WEATHER_KEYS[(idx + 1) % WEATHER_KEYS.length];
    this.setWeatherPreset(nextKey);
    return nextKey;
  }

  spawnRacers(entries) {
    for (const v of this.allVehicles) {
      v.disposeVisuals?.();
      if (v.root) this.stage.scene.remove(v.root);
    }
    this.allVehicles = [];
    this.aiRacers = [];
    this.playerVehicle = null;

    const gridEntries = [];
    const laneOffsets = [-3.0, 3.0, -1.6, 1.8];
    const passingCfg = this.fh5Db?.ai?.passing || {};
    const hlOn = !!(WEATHER_PRESETS[this.weatherKey]?.headlights);
    const gripMul = WEATHER_PRESETS[this.weatherKey]?.gripMul ?? 1.0;

    entries.forEach((e, idx) => {
      const fh5Car = this.fh5Db?.cars?.[e.id] || null;
      const v = new VehiclePhysics(this.terrain, {
        ...(e.spec || {}),
        fh5: fh5Car,
        physicsSettings: this.fh5Db?.physicsSettings || null,
      });
      v.headlightsOn = hlOn;
      v.weatherGripScale = gripMul;
      if (e.model) {
        this.stage.scene.add(e.model);
        v.attachModel(e.model, {
          groundAoTexture: e.groundAoTexture || null,
          tireNormalMap: e.tireNormalMap || null,
          splatterMaskTexture: e.splatterMaskTexture || null,
          driverTemplate: e.driverTemplate || null,
        });
      }
      this.allVehicles.push(v);
      if (e.isPlayer) {
        this.playerVehicle = v;
        if (fh5Car?.audioBank) {
          this.audio.setBank(fh5Car.audioBank);
        }
      } else {
        const ai = new AiRacer(v, this.terrain, {
          skill: e.skill ?? (0.95 + idx * 0.03),
          laneOffset: laneOffsets[idx % laneOffsets.length],
          lanePhase: e.lanePhase,
          passingCfg,
        });
        ai.setDifficulty(this.aiDifficulty);
        this.aiRacers.push(ai);
      }
      gridEntries.push({ id: e.id, name: e.name, carName: e.spec?.name, vehicle: v, isPlayer: !!e.isPlayer });
    });

    this._gridBackup = gridEntries;
    this.director.setupGrid(gridEntries);
    this.rewindBuffer.clear();
    this._autoRewindRemaining = 0;
    if (this.playerVehicle && this.cameraRig) {
      this.cameraRig.snap(this.playerVehicle);
    }
  }

  setAiDifficulty(level) {
    this.aiDifficulty = level;
    for (let i = 0; i < this.aiRacers.length; i++) {
      this.aiRacers[i].setDifficulty(level);
    }
  }

  /** Triggers smooth animated rewind for `secondsBack` (used by tap or scripted call; holding Backspace/Y scrubs continuously!). */
  rewind(secondsBack = 3.0) {
    if (!this.rewindBuffer.startRewind()) return false;
    this._autoRewindRemaining = Math.max(0.4, secondsBack / this.rewindBuffer.rewindSpeed);
    this.events.emit("race:rewindStart", { availableSec: this.rewindBuffer.availableSeconds });
    return true;
  }

  _readPlayerControls() {
    const inp = this.input;
    const throttle = (inp.held("KeyW") || inp.held("ArrowUp")) ? 1 : 0;
    const brake = (inp.held("KeyS") || inp.held("ArrowDown")) ? 1 : 0;
    const left = (inp.held("KeyA") || inp.held("ArrowLeft")) ? 1 : 0;
    const right = (inp.held("KeyD") || inp.held("ArrowRight")) ? 1 : 0;
    const handbrake = inp.held("Space");
    const stickSteer = inp.stick?.x ? -inp.stick.x : 0;
    const digitalSteer = left - right;
    const useDigital = digitalSteer !== 0 || Math.abs(stickSteer) < 0.04;
    const steer = Math.max(-1, Math.min(1, digitalSteer || stickSteer));
    return { throttle, brake, steer, handbrake, isDigitalSteer: useDigital };
  }

  /** Remembers that the host skipped the countdown (`director.state = "racing"` before the first frame) so resets restore it. */
  _latchImmediateRace() {
    if (this.director?.state === "racing" && this._gridBackup && !this._forceImmediateRace && this.director.raceTime === 0) {
      this._forceImmediateRace = true;
    }
  }

  _emitHud(rawDt, rewinding) {
    if (!this._onHudUpdate || !this.playerVehicle) return;
    this._onHudUpdate({
      dt: rawDt,
      vehicle: this.playerVehicle,
      race: this.director.getPlayerState(),
      racers: this.director.racers,
      cameraMode: this.cameraRig?.mode,
      weather: this.weatherKey,
      rewinding,
      rewindAvailableSec: this.rewindBuffer.availableSeconds,
      rewindFraction: this.rewindBuffer.availableFraction,
    });
  }

  /** Draws the current state and refreshes the HUD without advancing time (the debug bridge does so after a reset). */
  _presentFrame() {
    const pv = this.playerVehicle;
    if (pv) {
      this.drivingLine.update(pv);
      this.stage.followSun(pv.position);
      this.stage.setMotionTelemetry?.({
        speedFactor: Math.max(0, Math.min(1, (pv.speedKmh - 92) / 135)),
        rewindFactor: this.rewindBuffer.rewindVisualBlend,
        dt: 0,
      });
    }
    this._syncVfxDepthBinding();
    this.stage.render();
    this._emitHud(0, this.rewindBuffer.rewinding);
  }

  step(rawDt) {
    if (!this.terrain || !this.director) return;
    if (this.paused) {
      this.input.endFrame();
      return;
    }
    this._latchImmediateRace();

    const clampedRaw = Math.min(0.05, Math.max(0.001, rawDt));
    const dt = clampedRaw * (this.timeScale.evaluateGlobal ? this.timeScale.evaluateGlobal(clampedRaw) : 1);
    this.gamepad?.poll?.(clampedRaw);
    if (this._rubSkillCooldown > 0) this._rubSkillCooldown = Math.max(0, this._rubSkillCooldown - dt);

    if (this.input.wasPressed("KeyC")) {
      const m = this.cameraRig?.cycleMode();
      this.events.emit("camera:changed", { mode: m });
    }
    if (this.input.wasPressed("KeyV")) {
      this.cycleWeatherPreset();
    }
    if (this.input.wasPressed("KeyR")) {
      this.rewindBuffer.stopRewind();
      this._autoRewindRemaining = 0;
      const pr = this.director.racers.find((r) => r.isPlayer);
      if (pr) {
        this.director.respawnRacer(pr);
        this.cameraRig?.snap(this.playerVehicle);
      }
    }
    if (this.input.wasPressed("KeyM")) {
      this.audio.toggleMute();
    }

    // Smooth 60Hz Time Rewind: hold Backspace or Y to scrub smoothly backward up to 5 seconds!
    const holdRewind = this.input.held("Backspace") || this.input.held("KeyY");
    if (holdRewind && !this.rewindBuffer.rewinding && (this.director.state === "racing" || this.director.state === "finished")) {
      if (this.rewindBuffer.startRewind()) {
        this.events.emit("race:rewindStart", { availableSec: this.rewindBuffer.availableSeconds });
      }
    }

    if (this.rewindBuffer.rewinding) {
      if (this._autoRewindRemaining > 0) {
        this._autoRewindRemaining = Math.max(0, this._autoRewindRemaining - clampedRaw);
      }
      const keepRewinding = holdRewind || this._autoRewindRemaining > 0;
      if (keepRewinding) {
        const stillHasHistory = this.rewindBuffer.stepRewind(clampedRaw, this.allVehicles, this.director);
        this.audio.playRewindPulse();
        if (!stillHasHistory) {
          this._autoRewindRemaining = 0;
          if (!holdRewind) {
            this.rewindBuffer.stopRewind();
            this.events.emit("race:rewindEnd", { raceTime: this.director.raceTime });
          }
        }
      } else {
        this.rewindBuffer.stopRewind();
        this.events.emit("race:rewindEnd", { raceTime: this.director.raceTime });
      }

      this.drivingLine.update(this.playerVehicle);
      if (this.playerVehicle && this.cameraRig) {
        this._mouse ??= { dx: 0, dy: 0 };
        this.cameraRig.update(this.playerVehicle, clampedRaw, this.input.takeMouse(this._mouse), 0);
        this.stage.followSun(this.playerVehicle.position);
        this.stage.setMotionTelemetry?.({
          speedFactor: 0.15,
          rewindFactor: this.rewindBuffer.rewindVisualBlend,
          dt: clampedRaw,
        });
      }
      this._syncVfxDepthBinding();
      this.stage.render();

      this._emitHud(rawDt, true);
      this.input.endFrame();
      return;
    }

    const allowDrive = this.director.state === "racing";
    const countdownLeft = this.director.state === "countdown" ? this.director.countdown : 0;

    let playerProgress = 0;
    for (let i = 0; i < this.director.racers.length; i++) {
      if (this.director.racers[i].isPlayer) {
        playerProgress = this.director.racers[i].totalProgress;
        break;
      }
    }

    if (this.playerVehicle) {
      if (!allowDrive) {
        this.playerVehicle.velocity.set(0, 0, 0);
        this.playerVehicle.speed = 0;
        this.playerVehicle.speedKmh = 0;
        this.playerVehicle.braking = true;
        this.playerVehicle.throttleInput = (this.input.held("KeyW") || this.input.held("ArrowUp")) ? 1 : 0;
        const targetRev = this.playerVehicle.throttleInput > 0 ? this.playerVehicle.redlineRpm * 0.78 : this.playerVehicle.idleRpm;
        this.playerVehicle.rpm += (targetRev - this.playerVehicle.rpm) * Math.min(1, 10 * dt);
        const revFrac = Math.max(0, (this.playerVehicle.rpm - this.playerVehicle.idleRpm) / Math.max(1000, this.playerVehicle.redlineRpm));
        this.playerVehicle.revRockRoll = Math.sin(countdownLeft * 26.0) * 0.022 * revFrac;
        this.playerVehicle.syncVisuals();
      } else {
        this.playerVehicle.revRockRoll = 0;
        const ctrl = this._readPlayerControls();
        this.playerVehicle.step(ctrl, dt);
        if (this.playerVehicle.lastWallHitSpeed > 5.5) {
          const wallSev = Math.min(1, this.playerVehicle.lastWallHitSpeed / 22.0);
          this.audio.playMetalClash(wallSev);
          this.cameraRig?.addDirectionalShake(0, -wallSev * 0.22, wallSev * 0.48);
        }
      }
      this.vfx.emitForVehicle(this.playerVehicle, dt, true);
      this.audio.update(this.playerVehicle, dt);
    }

    for (let idx = 0; idx < this.aiRacers.length; idx++) {
      const ai = this.aiRacers[idx];
      if (!allowDrive) {
        ai.vehicle.velocity.set(0, 0, 0);
        ai.vehicle.speed = 0;
        ai.vehicle.speedKmh = 0;
        ai.vehicle.braking = true;
        const blip = Math.sin(countdownLeft * (5.2 + idx * 1.4) + idx * 2.1) > -0.15 ? 1 : 0;
        const aiTargetRpm = blip ? ai.vehicle.redlineRpm * (0.68 + (idx % 2) * 0.1) : ai.vehicle.idleRpm;
        ai.vehicle.rpm += (aiTargetRpm - ai.vehicle.rpm) * Math.min(1, 9 * dt);
        const aiRevFrac = Math.max(0, (ai.vehicle.rpm - ai.vehicle.idleRpm) / Math.max(1000, ai.vehicle.redlineRpm));
        ai.vehicle.revRockRoll = Math.sin(countdownLeft * (24.0 + idx * 3.0) + idx) * 0.024 * aiRevFrac;
        ai.vehicle.justShifted = blip === 0 && aiRevFrac > 0.52 && Math.random() < dt * 2.5;
        ai.vehicle.syncVisuals();
      } else {
        ai.vehicle.revRockRoll = 0;
        let aiRacerRec = null;
        for (let r = 0; r < this.director.racers.length; r++) {
          if (this.director.racers[r].vehicle === ai.vehicle) {
            aiRacerRec = this.director.racers[r];
            break;
          }
        }
        const nextCp = aiRacerRec ? this.director.checkpoints[aiRacerRec.nextCp] : null;
        const progDelta = aiRacerRec ? aiRacerRec.totalProgress - playerProgress : 0;
        const aiCtrl = ai.computeControls(dt, this.allVehicles, true, nextCp, progDelta);
        ai.vehicle.step(aiCtrl, dt);
      }
      this.vfx.emitForVehicle(ai.vehicle, dt, false);
    }

    // Rigid-body Car-vs-Car Collision + Metal Sparks + Audio Clash + Directional Camera Jolt + Trading Paint Skill!
    const imp = this._impactScratch;
    for (let i = 0; i < this.allVehicles.length; i++) {
      for (let j = i + 1; j < this.allVehicles.length; j++) {
        const va = this.allVehicles[i];
        const vb = this.allVehicles[j];
        if (VehiclePhysics.resolveCarCollision(va, vb, imp)) {
          if (imp.severity > 0.06) {
            this.vfx.spawnCollisionSparks(imp.x, imp.y, imp.z, imp.nx, imp.nz, imp.severity);
          }
          const involvesPlayer = va === this.playerVehicle || vb === this.playerVehicle;
          if (involvesPlayer && imp.severity > 0.08) {
            this.audio.playMetalClash(imp.severity);
            const signP = va === this.playerVehicle ? -1 : 1;
            const pYaw = this.playerVehicle.yaw;
            const worldKx = imp.nx * signP * imp.severity * 0.42;
            const worldKz = imp.nz * signP * imp.severity * 0.42;
            const localLat = worldKx * Math.cos(pYaw) - worldKz * Math.sin(pYaw);
            const localLong = worldKx * Math.sin(pYaw) + worldKz * Math.cos(pYaw);
            this.cameraRig?.addDirectionalShake(localLat, -imp.severity * 0.14, localLong);

            if (allowDrive && this._rubSkillCooldown <= 0 && this.playerVehicle.speedKmh > 45 && imp.severity < 0.72) {
              this._rubSkillCooldown = 3.5;
              this.director.awardExternalSkill("贴身肉搏", 300);
            }
          }
        }
      }
    }

    // Update destructible fences, cacti, scrub, stakes & flying rigid-body debris chunks!
    this.destructibles.update(dt, this.allVehicles, {
      playerVehicle: this.playerVehicle,
      vfx: this.vfx,
      director: this.director,
      audio: this.audio,
      cameraRig: this.cameraRig,
      rewindBuffer: this.rewindBuffer,
    });

    this.director.update(dt);
    this.director.emitCheckpointFlares(this.vfx, dt);

    if (allowDrive) {
      this.rewindBuffer.record(dt, this.allVehicles, this.director);
    }

    this.drivingLine.update(this.playerVehicle);
    this.vfx.update(dt, this.stage.camera.position);
    this.terrain.update?.(dt);
    if (this._onFrameUpdate) this._onFrameUpdate(dt);

    if (this.playerVehicle && this.cameraRig) {
      this._mouse ??= { dx: 0, dy: 0 };
      const lookBack = this.input.held("KeyB");
      this.cameraRig.update(this.playerVehicle, dt, this.input.takeMouse(this._mouse), countdownLeft, lookBack);
      this.stage.followSun(this.playerVehicle.position);
      const speedFactor = Math.max(0, Math.min(1, (this.playerVehicle.speedKmh - 92) / 135));
      this.stage.setMotionTelemetry?.({
        speedFactor,
        rewindFactor: this.rewindBuffer.rewindVisualBlend,
        dt,
      });
    }

    this._syncVfxDepthBinding();
    this.stage.render();

    this._emitHud(rawDt, false);

    this.input.endFrame();
  }

  setPaused(paused) {
    this.paused = !!paused;
    const ctx = this.audio.ctx;
    if (ctx) (this.paused ? ctx.suspend() : ctx.resume()).catch(() => {});
  }

  /** Starts the realtime loop. Does nothing while the debug bridge holds the clock (`?qa=1` or `__3A_DEBUG__.pause()`). */
  start() {
    if (this._raf || this.debug.paused) return;
    this._lastTime = performance.now();
    const loop = (now) => {
      this._raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, Math.max(0.001, (now - this._lastTime) / 1000));
      this._lastTime = now;
      this.step(dt);
    };
    this._raf = requestAnimationFrame(loop);
  }

  stop() {
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
  }

  dispose() {
    this.stop();
    if (this._ownsDebug) this.debug.uninstall();
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this._unlock);
      window.removeEventListener("pointerdown", this._unlock);
    }
    for (const v of this.allVehicles) {
      v.disposeVisuals?.();
      if (v.root) this.stage.scene.remove(v.root);
    }
    this.allVehicles.length = 0;
    this.aiRacers.length = 0;
    this.playerVehicle = null;
    if (this.terrainMesh) {
      this.stage.scene.remove(this.terrainMesh);
      this.terrainMesh.traverse?.((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) m?.dispose?.();
        }
      });
      this.terrainMesh = null;
    }
    if (this.director?.gateGroup) {
      this.stage.scene.remove(this.director.gateGroup);
      this.director.gateGroup.traverse?.((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          o.material?.map?.dispose?.();
          o.material?.dispose?.();
        }
      });
    }
    this.cameraRig?.dispose?.();
    this.destructibles.dispose();
    this.drivingLine.dispose();
    this.input.dispose();
    this.vfx.dispose();
    this.audio.dispose();
    this.stage.dispose();
  }
}
