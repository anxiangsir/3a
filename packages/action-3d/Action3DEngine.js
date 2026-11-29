// High-level 3D action engine facade combining @3a/core, @3a/coach, Three.js Stage, BVH collision, and main loop.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import {
  EventBus,
  TimeScaleStack,
  Input,
  TouchOverlay,
  detectTouchMode,
  AssetManager,
  Catalog,
  DebugBridge,
} from "../core/index.js";
import { Stage } from "./Stage.js";
import { OrbitCamera } from "./OrbitCamera.js";
import { CollisionWorld, parseCollisionBinary } from "./CollisionWorld.js";
import { CombatWorld } from "./CombatWorld.js";

const round3 = (v) => {
  const q = Math.round(v * 1000) / 1000;
  return q === 0 ? 0 : q;
};

function actorDebugState(actor) {
  if (!actor) return null;
  const p = actor.ch.position;
  return {
    id: actor.id,
    hp: round3(actor.hp),
    x: round3(p.x),
    y: round3(p.y),
    z: round3(p.z),
    state: actor.state,
    clip: actor.ch.clipName ?? null,
  };
}

export class Action3DEngine {
  constructor({
    container,
    assetBaseUrl = "",
    touch = detectTouchMode(),
    touchOptions = {},
    stageOptions = {},
    inputOptions = {},
    debugAliases = [],
  } = {}) {
    this.touchEnabled = !!touch;
    this.events = new EventBus();
    this.timeScale = new TimeScaleStack();
    this.catalog = new Catalog();
    this.debug = new DebugBridge({ aliases: debugAliases });
    this.debug.install();

    this.stage = new Stage(container, { mobile: this.touchEnabled, ...stageOptions });
    this.input = new Input(this.stage.dom, inputOptions);
    this.touch = this.touchEnabled ? new TouchOverlay(this.input, touchOptions) : null;

    this.gltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    this.assets = new AssetManager({
      baseUrl: assetBaseUrl,
      onUrlModifier: (fn) => THREE.DefaultLoadingManager.setURLModifier(fn),
      decoders: {
        glb: async (bytes, entry) => {
          await MeshoptDecoder.ready;
          const dir = entry.path.replace(/[^/]+$/, "");
          return this.gltfLoader.parseAsync(
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
            dir,
          );
        },
        gltf: async (bytes, entry) => {
          await MeshoptDecoder.ready;
          const dir = entry.path.replace(/[^/]+$/, "");
          return this.gltfLoader.parseAsync(
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
            dir,
          );
        },
        collision: async (bytes) => {
          await MeshoptDecoder.ready;
          return parseCollisionBinary(bytes, MeshoptDecoder);
        },
        texture: async (bytes, entry) => {
          if (typeof Blob === "undefined" || typeof createImageBitmap !== "function") {
            return { isTexture: true, image: bytes, userData: { path: entry.path } };
          }
          const ext = entry.path.split(".").pop()?.toLowerCase() || "";
          const mime = ext === "webp" ? "image/webp" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/png";
          const bmp = await createImageBitmap(new Blob([bytes], { type: mime }), { imageOrientation: "none", premultiplyAlpha: "none" });
          const tex = new THREE.Texture(bmp);
          tex.flipY = entry.flipY ?? false;
          tex.wrapS = entry.repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
          tex.wrapT = entry.repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
          if (entry.srgb) tex.colorSpace = THREE.SRGBColorSpace;
          if (entry.mipmaps === false) {
            tex.generateMipmaps = false;
            tex.minFilter = THREE.LinearFilter;
          }
          tex.needsUpdate = true;
          return tex;
        },
      },
    });

    this.world = null;
    this.camera = null;
    this.coach = null;
    this.coachOverlay = null;
    this.state = "loading"; // loading | ready | fight | victory | defeat
    this.paused = false;
    if (THREE.Timer) {
      const timer = new THREE.Timer();
      timer.running = false;
      timer.start = () => { timer.reset(); timer.running = true; };
      timer.stop = () => { timer.running = false; };
      this.clock = timer;
      this._useTimer = true;
    } else {
      this.clock = new THREE.Clock(false);
      this._useTimer = false;
    }
    this._frameRing = new Float64Array(120);
    this._frameIdx = 0;
    this._frameCount = 0;
    this._frameSum = 0;
    this.lastFrame = null;
    this.fpsTick = 0;
    this._running = false;
    this._endTimers = [];
    this._offActorDead = null;
    this._fpsEvent = { fps: 0 };

    this.debug.setClock(() => this.world?.simTime ?? 0);
    const engine = this;
    this.debug.attach({
      isReady: () => this.state !== "loading" && !!this.world,
      state: () => this.debugState(),
      step: (dt) => this.step(dt),
      render: () => {
        this.world?.syncView(0);
        this.coachOverlay?.render();
        this.stage.render();
      },
      setKey: (code, isDown) => (isDown ? this.input.down(code) : this.input.up(code)),
      clearInput: () => this.input.reset(),
      startLoop: () => this.startLoop(),
      stopLoop: () => this.stopLoop(),
    }).extend({
      engine: this,
      get world() { return engine.world; },
    });
  }

  /** Hot-swaps the active arena geometry, lighting, RVT/skyDome, and BVH CollisionWorld on an existing CombatWorld. */
  swapArena({
    arenaJson,
    arenaGltf,
    collisionGeometry,
    rvtTexture = null,
    topLayerTexture = null,
    skyDomeTexture = null,
    rvtOptions = null,
  }) {
    if (!this.world) {
      return this.createWorld({
        arenaJson,
        arenaGltf,
        collisionGeometry,
        rvtTexture,
        topLayerTexture,
        skyDomeTexture,
        rvtOptions,
      });
    }
    if (this.world.collision?.mesh?.parent) {
      this.world.collision.mesh.parent.remove(this.world.collision.mesh);
      this.world.collision.mesh.geometry?.dispose?.();
    }
    this.stage.setupEnvironment(arenaJson, { skyDomeTexture });
    const occluders = this.stage.mountArenaMesh(arenaGltf.scene, arenaJson);
    if (rvtTexture || topLayerTexture) {
      this.stage.applyArenaRvtBlending(arenaGltf.scene, arenaJson?.rvt, {
        rvtTexture,
        topLayerTexture,
        ...(rvtOptions || {}),
      });
    }
    const collision = new CollisionWorld(collisionGeometry, arenaJson);
    this.stage.scene.add(collision.mesh);
    this.world.collision = collision;
    this.world.arena = arenaJson;
    this.camera?.setWorld(collision, occluders);
    for (const actor of this.world.actors) {
      if (actor.ctl) actor.ctl.world = collision;
    }
    return this.world;
  }

  /** Builds arena visuals, BVH collision world, OrbitCamera, optional RVT/skyDome enhancements, and returns a new CombatWorld. */
  createWorld({
    arenaJson,
    arenaGltf,
    collisionGeometry,
    playerHeight = 1.8,
    rvtTexture = null,
    topLayerTexture = null,
    skyDomeTexture = null,
    rvtOptions = null,
  }) {
    if (this.world?.collision?.mesh?.parent) {
      this.world.collision.mesh.parent.remove(this.world.collision.mesh);
    }
    this._offActorDead?.();
    this._offActorDead = null;

    this.stage.setupEnvironment(arenaJson, { skyDomeTexture });
    const occluders = this.stage.mountArenaMesh(arenaGltf.scene, arenaJson);
    if (rvtTexture || topLayerTexture) {
      this.stage.applyArenaRvtBlending(arenaGltf.scene, arenaJson?.rvt, {
        rvtTexture,
        topLayerTexture,
        ...(rvtOptions || {}),
      });
    }
    const collision = new CollisionWorld(collisionGeometry, arenaJson);
    this.stage.scene.add(collision.mesh);

    this.camera = new OrbitCamera(this.stage.camera, collision, occluders);
    this.camera.height = Math.max(1.2, playerHeight * 0.85);

    this.world = new CombatWorld({
      engine: this,
      stage: this.stage,
      camera: this.camera,
      collision,
      arenaJson,
    });

    this._offActorDead = this.events.on("actor:dead", ({ actor }) => {
      if (this.state !== "fight" || !this.world) return;
      const isBoss = this.world.bosses.includes(actor) || actor === this.world.boss;
      if (isBoss) {
        const allBossesDead = this.world.bosses.length > 0
          ? this.world.bosses.every((b) => !b.alive)
          : !this.world.boss?.alive;
        if (allBossesDead && !this.world.hasPendingWave?.()) {
          this.state = "victory";
          this.events.emit("fight:end", { result: "victory", actor });
          this._scheduleEnd("victory", 2500);
        }
      } else if (actor === this.world.player) {
        for (const b of this.world.bosses) b.brain?.onKilledTarget?.();
        if (!this.world.bosses.length) this.world.boss?.brain?.onKilledTarget?.();
        this.state = "defeat";
        this.events.emit("fight:end", { result: "defeat", actor });
        this._scheduleEnd("defeat", 2200);
      }
    });

    return this.world;
  }

  _scheduleEnd(result, delayMs) {
    const id = setTimeout(() => {
      this.events.emit("fight:endscreen", { result });
      document.exitPointerLock?.();
    }, delayMs);
    this._endTimers.push(id);
  }

  clearEndTimers() {
    for (const id of this._endTimers) clearTimeout(id);
    this._endTimers.length = 0;
  }

  /** Attaches a CoachEngine (and optional CoachOverlay) to the time-scale stack and input stream. */
  attachCoach(coach, overlay = null) {
    this.coach = coach;
    this.coachOverlay = overlay;
    this.timeScale.setProvider("coach", (rawDt) => coach.timeScale(rawDt));
    this.input.subscribe((code, isDown) => coach.onKey(code, isDown));
    return coach;
  }

  /** Registers a material variant descriptor `{ root, mutate }` on Stage for shader precompilation. */
  registerWarmUpVariant(variant) {
    return this.stage.registerWarmUpVariant(variant);
  }

  /** Precompiles all scene, VFX template, and registered variant shaders before combat starts. */
  async warmUp(opts = {}) {
    const vfxObjects = this.world?.vfx?.getWarmUpObjects?.() || [];
    const extraObjects = opts.extraObjects?.length ? [...vfxObjects, ...opts.extraObjects] : vfxObjects;
    return this.stage.warmUp({ ...opts, extraObjects });
  }

  setState(next) {
    this.state = next;
    this.events.emit("engine:state", { state: next });
  }

  _recordFrameMs(ms) {
    const ring = this._frameRing;
    if (this._frameCount === ring.length) {
      this._frameSum -= ring[this._frameIdx];
    } else {
      this._frameCount++;
    }
    ring[this._frameIdx] = ms;
    this._frameSum += ms;
    this._frameIdx = (this._frameIdx + 1) % ring.length;
  }

  fps() {
    if (!this._frameCount || this._frameSum <= 0) return 0;
    return (1000 * this._frameCount) / this._frameSum;
  }

  /** Starts the realtime loop. Does nothing while the debug bridge holds the clock (`?qa=1` or `__3A_DEBUG__.pause()`). */
  startLoop() {
    if (this._running || this.debug.paused) return;
    this._running = true;
    const tick = () => {
      if (!this._running) return;
      requestAnimationFrame(tick);
      const now = performance.now();
      if (this.lastFrame != null) {
        this._recordFrameMs(now - this.lastFrame);
      }
      this.lastFrame = now;

      if (this.state === "loading" || this.paused || (this.touch?.portrait && this.state !== "ready")) {
        return;
      }

      let rawDt = 1 / 60;
      if (this._useTimer) {
        this.clock.update(now);
        const d = this.clock.getDelta();
        rawDt = Math.min(d > 0 ? d : 1 / 60, 1 / 20);
      } else {
        rawDt = Math.min(this.clock.running ? this.clock.getDelta() : 1 / 60, 1 / 20);
      }
      if (this.state !== "ready" && this.world) {
        const globalScale = this.timeScale.evaluateGlobal(rawDt);
        const simDt = rawDt * globalScale;
        this.world.step(simDt, this.state);
        this.coach?.update(simDt, rawDt);
        this.coachOverlay?.render();
        this.input.endFrame();
      }

      this.stage.render();

      if ((this.fpsTick = (this.fpsTick + 1) % 30) === 0) {
        this._fpsEvent.fps = this.fps();
        this.events.emit("engine:fps", this._fpsEvent);
      }
    };
    requestAnimationFrame(tick);
  }

  stopLoop() {
    this._running = false;
  }

  /** Steps simulation + coach + renderer by a fixed rawDt (ideal for deterministic QA & headless stepping). */
  step(rawDt = 1 / 60) {
    if (this.state !== "ready" && this.state !== "loading" && this.world) {
      const globalScale = this.timeScale.evaluateGlobal(rawDt);
      const simDt = rawDt * globalScale;
      this.world.step(simDt, this.state);
      this.coach?.update(simDt, rawDt);
      this.coachOverlay?.render();
      this.input.endFrame();
    }
    this.stage.render();
  }

  /** JSON-serializable snapshot published as `__3A_DEBUG__.state()`: engine state, simulation clock, player and primary boss. */
  debugState() {
    const world = this.world;
    return {
      state: this.state,
      simTime: round3(world?.simTime ?? 0),
      player: actorDebugState(world?.player),
      boss: actorDebugState(world?.boss),
    };
  }

  dispose() {
    this.stopLoop();
    this.debug.uninstall();
    this.clearEndTimers();
    this.events.clear();
    this.world?.resetSubsystems?.();
    if (this.world?.collision?.mesh) {
      this.stage.scene.remove(this.world.collision.mesh);
      this.world.collision.mesh.geometry?.dispose?.();
      this.world.collision.mesh.material?.dispose?.();
    }
    this.coachOverlay?.dispose?.();
    this.input.dispose();
    this.stage.dispose();
  }
}
