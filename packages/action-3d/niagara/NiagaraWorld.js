/**
 * NiagaraWorld.js — public API of the Niagara emulator (Black Myth: Wukong cooked Niagara, UE 5.0).
 *
 *   import { NiagaraWorld } from ".../niagara/NiagaraWorld.js";
 *   import { NiagaraLibrary, diskFetch, httpFetch } from ".../niagara/NiagaraLibrary.js";
 *   const library = new NiagaraLibrary({ fetch: httpFetch("/assets/vfx2/"), diData });  // see NiagaraLibrary.js
 *   const world = new NiagaraWorld({
 *     library,
 *     dataInterfaces: { ...CurveDataInterfaces, ...WorldDataInterfaces },   // merged DI maps (UE class name -> DI class)
 *     worldAdapter,                     // plain object handed to DIs as scope.world (raycastUE, sceneDepth, ...)
 *     resourceTableBinder,              // optional (shader, bind, worldAdapter, frame) for View / SceneTextures slots
 *     scalability: { spawnCountScale: 1, maxParticlesPerEmitter: 100000, maxParticlesPerSystem: 250000 },
 *     qualityLevel: 3, seed: 1,
 *   });
 *   const sys = await world.spawn("/Game/…/NG_X", {
 *     transform: { position: [x, y, z] /* UE cm *\/, rotation: [qx, qy, qz, qw], scale: [1, 1, 1] },
 *     // or attachTo: () => ({ matrix: Float64Array(16) UE local->world, row-vector, cm; velocity?: [x,y,z] cm/s })
 *     //    (an object with getUEMatrix() or .matrix works too; velocity defaults to the position delta / dt)
 *     userParameters: { "User.Delay": 0.2 }, userObjects: { "User.GS_EfxSelfSkeletalMesh": meshProvider },
 *     autoRelease: true,               // remove from the world once complete (default)
 *     warmup: true,                     // run the system's WarmupTime / WarmupTickCount (default)
 *     seed,                             // per-instance random seed (deterministic tests)
 *   });
 *   sys.setUserParameter("User.Delay", 0.5); sys.setUserObject("User.X", obj);
 *   sys.deactivate();   // stop spawning, finish naturally;   sys.kill();   // remove now
 *   world.tick(dt, { camera: { positionUE, forwardUE, upUE, fovDeg /* vertical *\/, aspect, near, far, viewportSize } });
 *   for (const em of world.liveEmitters()) renderer.draw(em);   // renderer contract: NiagaraEmitterBase.js header
 *   world.stats -> {systems, emitters, particles, tickMs, lastTickMs}
 *
 * spawnSync(asset, opts) works with an asset already returned by library.loadSystem.
 *
 * ---------------------------------------------------------------------------------------------------------------------
 * Data-interface contract (core consumes, DI modules provide; maps merged by the integrator):
 *   export const <Group>DataInterfaces = { [UEClassName]: DIClass }   (e.g. "NiagaraDataInterfaceCurve"; "FastPathLibrary"
 *   for VM externals without a data interface)
 *   DIClass.create(def, scope) -> inst
 *     def   = raw dataInterfaces[export] ({export, class, name, curve?, props}); for a parameter that several scripts
 *             share, the definition with a SetVariables_ name, else the one with most props (null for FastPathLibrary)
 *     scope = { system, emitter /* owning emitter or null *\/, script, world (worldAdapter), library (NiagaraLibrary,
 *               .diData), niagaraWorld, parameterName (canonical parameter name), userParameter, userObject }
 *     One instance per canonical parameter name per system instance (NiagaraSystem.canonicalDIName), shared by every
 *     script (system, CPU particle, GPU compute) naming it; User.* DIs one per user parameter.
 *   inst.tick?(frame)                    once per system tick before any script runs
 *   inst.cpu?(fnInfo) -> fn | null       VectorVM external (VectorVM.js header); null = unsupported (zero outputs, counted)
 *   inst.gpu?(abiDI, bind, frame)        per dispatch of every shader using it (bind: NiagaraEmitterGPU.js header)
 *   inst.preStage?(stage, frame) / inst.postStage?(stage, frame)   around every dispatch;
 *                                        stage = {name, iterationSource, isIterationSource, isOutput}
 *   inst.iterationSize?() -> [x, y, z]   cells for simulation stages iterating over this DI
 *   inst.setUserObject?(obj)             when the integrator rebinds a User DI object
 *   inst.dispose?()
 *   scope.system: NiagaraSystemInstance (key, getParameter(name), userDataInterface(name), getUserObject(name),
 *                 ownerUE {position, rotation, scale, velocity, matrix}, emitters, findEmitter(name))
 *   scope.emitter: NiagaraEmitterBase (name, index, gpu, data, layout, getParameter, findEmitter, gpuState, spawnedIDs …)
 *   frame = { time, deltaTime, tickCounter, camera, view (Float32Array View uniform buffer, NiagaraParams.VIEW_FIELDS),
 *             viewMatrices (worldToClip, viewToClip, … Float64Array UE row-vector) }
 * ---------------------------------------------------------------------------------------------------------------------
 */
import { NoiseTable } from "./VectorVM.js";
import { VIEW_SIZE, fillViewBuffer } from "./NiagaraParams.js";
import { NiagaraSystemInstance } from "./NiagaraSystem.js";

export { NiagaraSystemInstance };

const DEFAULT_CAMERA = Object.freeze({ positionUE: [-1000, 0, 300], forwardUE: [1, 0, 0], upUE: [0, 0, 1], fovDeg: 60, aspect: 16 / 9, near: 10, far: 1e6, viewportSize: [1920, 1080] });

export class NiagaraWorld {
  constructor({ library, dataInterfaces = {}, worldAdapter = {}, resourceTableBinder = null, scalability = {}, qualityLevel = 3, seed = 1 } = {}) {
    if (!library) throw new Error("NiagaraWorld: library required");
    this.library = library;
    this.dataInterfaces = dataInterfaces;
    this.worldAdapter = worldAdapter;
    this.resourceTableBinder = resourceTableBinder;
    this.scalability = { spawnCountScale: 1, maxParticlesPerEmitter: 100000, maxParticlesPerSystem: 250000, ...scalability };
    this.qualityLevel = qualityLevel;
    this.systems = [];
    this.time = 0;
    this.tickCounter = 0;
    this.noise = new NoiseTable(seed);
    this.collectionOverrides = new Map();
    this._seed = seed | 0;
    this._nextId = 1;
    // View uniform buffer shared by every GPU dispatch of a frame
    this.viewBuffer = new ArrayBuffer(VIEW_SIZE);
    this.viewF32 = new Float32Array(this.viewBuffer);
    this.viewU32 = new Uint32Array(this.viewBuffer);
    this.viewMatrices = fillViewBuffer(this.viewF32, DEFAULT_CAMERA);
    this.camera = DEFAULT_CAMERA;
    // RWInstanceCounts shared by every GPU emitter (slots allocated per emitter)
    this.instanceCountsRes = { kind: "buffer", format: "uint", components: 1, data: new Uint32Array(1024) };
    this._freeSlots = [];
    this._slotTop = 0;
    this.stats = { systems: 0, emitters: 0, particles: 0, tickMs: 0, lastTickMs: 0, ticks: 0, spawned: 0, released: 0 };
  }

  _nextSeed() {
    this._seed = (Math.imul(this._seed, 1664525) + 1013904223) | 0;
    return this._seed;
  }

  /** Override a parameter collection value ("NPC.<Collection>.<Name>") for every system. */
  setCollectionParameter(name, value, type = "NiagaraFloat") {
    this.collectionOverrides.set(name, { value, type });
  }

  allocInstanceCountSlots(n) {
    const i = this._freeSlots.findIndex((s) => s.n === n);
    if (i >= 0) return this._freeSlots.splice(i, 1)[0].base;
    const base = this._slotTop;
    this._slotTop += n;
    if (this._slotTop > this.instanceCountsRes.data.length) {
      const d = new Uint32Array(Math.max(this._slotTop, this.instanceCountsRes.data.length * 2));
      d.set(this.instanceCountsRes.data);
      this.instanceCountsRes.data = d;
    }
    return base;
  }
  freeInstanceCountSlots(base, n) {
    this.instanceCountsRes.data.fill(0, base, base + n);
    this._freeSlots.push({ base, n });
  }

  /** Spawn a system (key "/Game/…", raw stem, raw def, or loaded asset). */
  async spawn(system, opts = {}) {
    const asset = system && system.def && system.gpu ? system : await this.library.loadSystem(system);
    return this.spawnSync(asset, opts);
  }

  spawnSync(asset, opts = {}) {
    const inst = new NiagaraSystemInstance(this, asset, opts);
    this.systems.push(inst);
    this.stats.spawned++;
    return inst;
  }

  _frameFor(dt, frame = {}) {
    if (frame.camera && frame.camera !== this._cameraSrc) {
      this._cameraSrc = frame.camera;
      this.camera = { ...DEFAULT_CAMERA, ...frame.camera };
      this.viewMatrices = fillViewBuffer(this.viewF32, this.camera);
    }
    return {
      time: this.time, deltaTime: dt, tickCounter: this.tickCounter, camera: this.camera, view: this.viewF32, viewMatrices: this.viewMatrices,
    };
  }

  /** Advance every live system by dt seconds. */
  tick(dt, frame = {}) {
    const t0 = performance.now();
    this.time += dt;
    this.tickCounter++;
    const f = this._frameFor(dt, frame);
    for (const s of this.systems) s.tick(dt, f);
    let keep = 0, emitters = 0, particles = 0;
    for (const s of this.systems) {
      if (s.complete && s.autoRelease) {
        s.dispose();
        this.stats.released++;
        continue;
      }
      this.systems[keep++] = s;
      for (const e of s.liveEmitters()) { emitters++; particles += e.count; }
    }
    this.systems.length = keep;
    const ms = performance.now() - t0;
    Object.assign(this.stats, { systems: keep, emitters, particles, lastTickMs: ms, tickMs: this.stats.tickMs + ms, ticks: this.stats.ticks + 1 });
  }

  *liveEmitters() {
    for (const s of this.systems) yield* s.liveEmitters();
  }

  /** Remove a system now (kill + release). */
  release(sys) {
    sys.kill();
    const i = this.systems.indexOf(sys);
    if (i >= 0) this.systems.splice(i, 1);
    sys.dispose();
  }

  dispose() {
    for (const s of this.systems) s.dispose();
    this.systems.length = 0;
  }
}
