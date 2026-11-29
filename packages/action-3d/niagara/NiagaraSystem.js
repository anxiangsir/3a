/**
 * NiagaraSystem.js — one running Niagara system instance (UE FNiagaraSystemInstance + its system simulation).
 *
 * Tick (UE 5.0 order):
 *   1. engine structs: PREV_ = last tick, then Global (dt, time), System (age, tick count, requested execution state …),
 *      Owner (transform from the attach provider or the fixed spawn transform, velocity from the position delta),
 *      Emitter[i] (NumParticles, TotalSpawnedParticles, SpawnCountScale, Age, RandomSeed, InstanceSeed);
 *   2. DI tick(frame) for every data interface instance of the system;
 *   3. SystemSpawnScript once (first tick), then SystemUpdateScript every tick: data set 0 = system data set (1 instance,
 *      inputs and outputs aliased), data set 1 = Spawn/UpdateInstance parameter data set filled through the cooked
 *      binding tables (Global/System/Owner/Emitter structs) plus User.* variables by name; constants =
 *      [Global][External][Literals];
 *   4. System.ExecutionState and per emitter "<E>.ExecutionState" + the spawn infos named by the emitter's compiled
 *      SpawnAttributes are read back; emitters tick in dependency order (event sources first);
 *   5. completion: the update script killing its instance, System.ExecutionState == Complete, or every emitter complete.
 *
 * Lifecycle: deactivate() requests Inactive (Engine.Owner.ExecutionState = 1); the cooked System/Emitter State modules
 * turn emitters Inactive, they stop spawning, complete once empty, the system completes when all emitters did.
 * When the script leaves System.ExecutionState non-Active, emitters still Active are forced Inactive [INFERENCE: UE
 * emitter state module semantics]; InactiveClear clears particles at once. kill() completes immediately.
 *
 * Parameter resolution by name (particle-script External stores, GPU External cbuffers, renderers' getParameter):
 *   "User.X" user store, "<Emitter>.X" / "System.X" / "Emitter.X" (as "<this emitter>.X") the system data set,
 *   "NPC.X" parameter collection defaults (world.setCollectionParameter overrides), "Engine.ExecutionCount" the spawn
 *   count of the running VM exec; anything else keeps the cooked default bytes of the store.
 *
 * Data interfaces: created only through world.dataInterfaces[UEClass].create(def, scope) (contract in NiagaraWorld.js);
 * missing classes / functions never throw: VM outputs are zero-filled, GPU fields stay zero / dummy resources, and
 * system.diStats counts them.
 */
import * as THREE from "three";
import { RandomStream, createDataSet } from "./VectorVM.js";
import {
  ExecState, EngineParams, ExternalParams, SystemConstantTable, cpuExternalParams, dataSetInfo, b64ToBytes,
  composeUE, fillOwner, typeWords, writeValue, readValue,
} from "./NiagaraParams.js";
import { NiagaraEmitterCPU } from "./NiagaraEmitterCPU.js";
import { NiagaraEmitterGPU } from "./NiagaraEmitterGPU.js";

const IDENTITY = () => new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export class NiagaraSystemInstance {
  /**
   * @param world  NiagaraWorld
   * @param asset  NiagaraLibrary asset
   * @param opts   {transform: {position, rotation: quat xyzw, scale}, attachTo, userParameters, userObjects, autoRelease, seed, warmup}
   */
  constructor(world, asset, opts = {}) {
    this.world = world;
    this.library = world.library;
    this.asset = asset;
    this.def = asset.def;
    this.key = asset.key;
    this.name = this.def.name;
    this.id = world._nextId++;
    const sys = this.def.system;
    this.seed = (opts.seed ?? (sys.determinism ? sys.randomSeed : world._nextSeed())) | 0;
    this.random = new RandomStream(this.seed);
    this.autoRelease = opts.autoRelease ?? true;
    this.requestedState = ExecState.Active;
    this.systemState = ExecState.Active;
    this.complete = false;
    this.completionReason = null;
    this.age = 0;
    this.tickCount = 0;
    this.spawned = false;
    this.stats = { ticks: 0, ms: 0, maxMs: 0, systemScriptMs: 0, exceptions: [] };

    // owner
    this.attachTo = opts.attachTo || null;
    this.ownerMatrix = IDENTITY();
    const tr = opts.transform;
    if (tr) composeUE(tr.position || [0, 0, 0], tr.rotation || [0, 0, 0, 1], tr.scale || [1, 1, 1], this.ownerMatrix);
    this.ownerVelocity = [0, 0, 0];
    this.ownerUE = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], velocity: this.ownerVelocity, matrix: this.ownerMatrix };
    this.ownerToWorld = new THREE.Matrix4();
    this._prevOwnerPos = null;

    // user parameters
    const up = sys.userParameters || {};
    const upEntries = (up.parameters || []).filter((p) => p.size != null && !String(p.type).startsWith("Class:"));
    const upData = b64ToBytes(up.data);
    this.userParams = new ExternalParams(upEntries, upData, Math.max(up.parameterSize || 0, upData.length, ...upEntries.map((p) => p.offset + p.size), 0));
    this.userDIParams = new Map((up.parameters || []).filter((p) => String(p.type).startsWith("Class:")).map((p) => [p.name, p]));
    this.userObjects = new Map(Object.entries(opts.userObjects || {}));
    for (const [k, v] of Object.entries(opts.userParameters || {})) this.setUserParameter(k, v);

    // data sets
    const cd = sys.compiledData || { dataSets: {} };
    this.cd = cd;
    this.sysInfo = dataSetInfo(cd.dataSets.system || { variables: [] });
    this.sysDS = createDataSet(this.sysInfo.numFloat, this.sysInfo.numInt, 1, this.sysInfo.numHalf);
    this.instInfo = {
      spawn: dataSetInfo(cd.dataSets.spawnInstance || { variables: [] }),
      update: dataSetInfo(cd.dataSets.updateInstance || { variables: [] }),
    };
    this.instDS = {
      spawn: createDataSet(this.instInfo.spawn.numFloat, this.instInfo.spawn.numInt, 1, this.instInfo.spawn.numHalf),
      update: createDataSet(this.instInfo.update.numFloat, this.instInfo.update.numInt, 1, this.instInfo.update.numHalf),
    };
    this._scratch = new DataView(new ArrayBuffer(256));

    this.engine = new EngineParams(this.def.emitters.length);

    // data interfaces
    this.dis = [];
    this._diCache = new Map();
    this._userDIs = new Map();
    this.diStats = { missingClasses: new Map(), missingFunctions: new Map(), exceptions: new Map(), gpuMissing: new Map() };
    this._emitterNames = new Set(this.def.emitters.filter((h) => h.found).map((h) => h.uniqueName));
    this._liveParticles = 0;

    // emitters first (handle order; null = disabled / stripped / failed), so system-script DIs find their owner emitter
    this.emitters = new Array(this.def.emitters.length).fill(null);
    this.def.emitters.forEach((h, i) => {
      if (!h.found || h.enabled === false) return;
      try {
        if (h.gpu) {
          const g = asset.gpu.get(h.name);
          if (!g) { this._exception(`emitter ${h.name}: no GPU ABI`, null); return; }
          this.emitters[i] = new NiagaraEmitterGPU(this, h, i, g);
        } else this.emitters[i] = new NiagaraEmitterCPU(this, h, i);
      } catch (err) {
        this._exception(`emitter ${h.name} init`, err);
      }
    });

    // system scripts
    this.sysScripts = {
      spawn: this._prepSystemScript(sys.scripts?.spawn, "Spawn"),
      update: this._prepSystemScript(sys.scripts?.update, "Update"),
    };
    this.tickOrder = this._tickOrder();
    this._updateOwner(0);
    if (opts.warmup !== false) this._warmup();
  }

  // ------------------------------------------------------------------------------------------------------------
  // public

  /** number | boolean | number[] | typed array (words). */
  setUserParameter(name, value) {
    if (!name.startsWith("User.")) name = "User." + name;
    return this.userParams.set(name, value);
  }
  getUserParameter(name) { return this.userParams.get(name.startsWith("User.") ? name : "User." + name); }
  /** Bind an integrator object to a User DI parameter (e.g. "User.GS_EfxSelfSkeletalMesh"); DIs read it via scope.userObject / system.getUserObject(name). */
  setUserObject(name, obj) {
    if (!name.startsWith("User.")) name = "User." + name;
    this.userObjects.set(name, obj);
    const inst = this._userDIs.get(name);
    if (inst && inst.setUserObject) inst.setUserObject(obj);
  }
  getUserObject(name) { return this.userObjects.get(name); }

  deactivate() { this.requestedState = ExecState.Inactive; }
  kill(reason = "killed") {
    for (const e of this.emitters) if (e) e.kill();
    this._complete(reason);
  }
  get isComplete() { return this.complete; }
  *liveEmitters() { for (const e of this.emitters) if (e && !e.complete) yield e; }
  findEmitter(name) {
    for (const e of this.emitters) if (e && (e.name === name || e.handleName === name)) return e;
    return null;
  }

  /** Parameter value by name (see header). */
  getParameter(name, emitter = null) {
    const r = this._paramSlot(name, emitter);
    if (!r) return undefined;
    const dv = this._scratch;
    if (!this.resolveParam(name, dv, 0, r.size, emitter)) return undefined;
    return readValue(dv, 0, r.size, r.kinds, r.type);
  }

  // ------------------------------------------------------------------------------------------------------------
  // tick

  tick(dt, frame) {
    if (this.complete) return;
    const t0 = performance.now();
    try {
      this._tick(dt, frame);
    } catch (err) {
      this._exception("system tick", err);
      this.kill("exception");
    }
    const ms = performance.now() - t0;
    this.stats.ticks++;
    this.stats.ms += ms;
    if (ms > this.stats.maxMs) this.stats.maxMs = ms;
  }

  _tick(dt, frame) {
    this.age += dt;
    const E = this.engine;
    E.rotate();
    E.setGlobal(dt, frame.time ?? this.world.time, this.world.qualityLevel);
    this._updateOwner(dt);
    this._fillSystemStruct(frame);
    this._fillEmitterStructs();
    if (this.tickCount === 0) E.syncPrev();

    for (const inst of this.dis) {
      if (!inst.tick) continue;
      try { inst.tick(frame); } catch (err) { this._diException(inst, "tick", err); }
    }

    const ts = performance.now();
    if (!this.spawned) {
      this.spawned = true;
      this._runSystemScript("spawn");
    }
    const alive = this._runSystemScript("update");
    this.stats.systemScriptMs += performance.now() - ts;
    if (alive === 0) { this.kill("system script killed instance"); return; }

    const sv = this.sysInfo.variables.get("System.ExecutionState");
    let sysState = sv ? this.sysDS.inputI[sv.ints[0][0]][0] : this.requestedState;
    if (!sv && this.requestedState !== ExecState.Active) sysState = ExecState.Inactive;
    this.systemState = sysState;
    if (sysState === ExecState.Complete) { this.kill("System.ExecutionState Complete"); return; }

    let live = 0;
    for (const e of this.tickOrder) live += e.count;
    this._liveParticles = live;
    for (const e of this.tickOrder) {
      if (e.complete) continue;
      let st = this._readInt(`${e.name}.ExecutionState`, ExecState.Active);
      if (sysState === ExecState.InactiveClear) st = ExecState.InactiveClear;
      else if (sysState !== ExecState.Active && st === ExecState.Active) st = ExecState.Inactive;
      e.setExecutionState(st);
      e.spawnInfos = this._readSpawnInfos(e);
      const te = performance.now(), before = e.count;
      try {
        e.tick(dt, frame);
      } catch (err) {
        e.stats.errors++;
        e.lastError = String(err?.stack || err);
        this._exception(`emitter ${e.name} tick`, err);
        e.kill();
      }
      e.stats.ms += performance.now() - te;
      this._liveParticles += e.count - before;
      e.stats.ticks++;
    }
    this.tickCount++;
    if (this.tickOrder.every((e) => e.complete)) this._complete("all emitters complete");
  }

  _complete(reason) {
    if (this.complete) return;
    this.complete = true;
    this.completionReason = reason;
    this.systemState = ExecState.Complete;
  }

  _warmup() {
    const w = this.def.system.warmup || {};
    let n = w.tickCount | 0;
    const step = w.tickDelta || 1 / 15;
    if (!n && w.time > 0) n = Math.ceil(w.time / step);
    if (!n) return;
    const frame = this.world._frameFor(step);
    for (let i = 0; i < n && !this.complete; i++) this.tick(step, frame);
  }

  // ------------------------------------------------------------------------------------------------------------
  // engine structs

  _updateOwner(dt) {
    const a = this.attachTo;
    let provided = null;
    if (a) {
      const m = typeof a === "function" ? a() : a.getUEMatrix ? a.getUEMatrix() : a.matrix;
      if (m) this.ownerMatrix.set(m.matrix || m);
      provided = (m && m.velocity) || a.velocity || null;
    }
    const d = fillOwner(this.engine.owner.cur, this.ownerMatrix, [0, 0, 0]);
    if (provided) for (let k = 0; k < 3; k++) this.ownerVelocity[k] = provided[k];
    else if (a) {
      // velocity from the attach point's motion (UE: component velocity = position delta / dt)
      if (this._prevOwnerPos && dt > 0) for (let k = 0; k < 3; k++) this.ownerVelocity[k] = (d.position[k] - this._prevOwnerPos[k]) / dt;
      this._prevOwnerPos = d.position;
    }
    const f = this.engine.owner.cur.f32;
    f[104] = this.ownerVelocity[0]; f[105] = this.ownerVelocity[1]; f[106] = this.ownerVelocity[2];
    this.ownerUE.position = d.position; this.ownerUE.rotation = d.rotation; this.ownerUE.scale = d.scale;
    // UE world (cm, Z up) -> three.js world (m): (X, Z, Y) / 100; ownerToWorld = S · Mᵀ
    const m = this.ownerMatrix, s = 0.01;
    this.ownerToWorld.set(
      s * m[0], s * m[4], s * m[8], s * m[12],
      s * m[2], s * m[6], s * m[10], s * m[14],
      s * m[1], s * m[5], s * m[9], s * m[13],
      0, 0, 0, 1,
    );
  }

  _fillSystemStruct(frame) {
    const b = this.engine.system.cur, f = b.f32, i = b.i32;
    const cam = frame.camera?.positionUE;
    const p = this.ownerUE.position;
    f[0] = 0;
    f[1] = cam ? Math.hypot(cam[0] - p[0], cam[1] - p[1], cam[2] - p[2]) : 0;
    f[2] = 0; // LODDistanceFraction: effect-type cull distance unknown here [INFERENCE: 0 = closest]
    f[3] = this.age;
    i[4] = this.requestedState;
    i[5] = this.tickCount;
    let n = 0, alive = 0;
    for (const e of this.emitters) if (e) { n++; if (!e.complete) alive++; }
    i[6] = n; i[7] = alive; i[8] = 0; i[9] = this.def.system.randomSeed | 0;
  }

  _fillEmitterStructs() {
    const scale = this.world.scalability.spawnCountScale;
    this.emitters.forEach((e, k) => {
      const b = this.engine.emitters[k].cur;
      if (!e) { b.i32.fill(0); return; }
      e.spawnCountScale = scale;
      b.i32[0] = e.count; b.i32[1] = e.totalSpawned; b.f32[2] = scale; b.f32[3] = e.age;
      b.i32[4] = e.def.randomSeed | 0; b.i32[5] = e.instanceSeed;
    });
  }

  // ------------------------------------------------------------------------------------------------------------
  // system scripts

  _prepSystemScript(exportIdx, which) {
    const script = exportIdx != null ? this.def.scripts[String(exportIdx)] : null;
    if (!script || !script.byteCode) return null;
    const kernel = this.library.vmKernel(script, this.key);
    if (!kernel) return null;
    const external = cpuExternalParams(script.executionParamStore);
    const table = new SystemConstantTable(script, external);
    const cd = this.cd;
    const bindings = [];
    const add = (b, get) => {
      for (const e of b?.FloatOffsets || []) bindings.push([get, e.ParameterOffset >> 2, e.DataSetComponentOffset, 0]);
      for (const e of b?.Int32Offsets || []) bindings.push([get, e.ParameterOffset >> 2, e.DataSetComponentOffset, 1]);
    };
    const E = this.engine;
    add(cd[`${which}InstanceGlobalBinding`], () => E.global.cur);
    add(cd[`${which}InstanceSystemBinding`], () => E.system.cur);
    add(cd[`${which}InstanceOwnerBinding`], () => E.owner.cur);
    (cd[`${which}InstanceEmitterBindings`] || []).forEach((b, k) => add(b, () => E.emitters[k].cur));
    const info = this.instInfo[which.toLowerCase()];
    const userVars = [...info.variables.values()].filter((v) => v.name.startsWith("User."));
    return { script, kernel, external, table, externals: this.bindVmExternals(script, null), bindings, userVars, which: which.toLowerCase() };
  }

  _runSystemScript(which) {
    const S = this.sysScripts[which];
    if (!S) return 1;
    const ds = this.instDS[which];
    for (const [get, word, comp, isInt] of S.bindings) {
      const b = get();
      if (isInt) { if (ds.inputI[comp]) ds.inputI[comp][0] = b.i32[word]; }
      else if (ds.inputF[comp]) ds.inputF[comp][0] = b.f32[word];
    }
    for (const v of S.userVars) this._copyUserToDS(v, ds);
    S.external.update((name, dv, off, size) => this.resolveParam(name, dv, off, size, null));
    S.table.refresh(this.engine);
    const sds = this.sysDS;
    sds.outputCount = 0; sds.outputOffset = 0; sds.inputOffset = 0;
    S.kernel.run({ numInstances: 1, constants: S.table.table, dataSets: [sds, ds], externals: S.externals, random: this.random, noise: this.world.noise });
    return sds.outputCount;
  }

  _copyUserToDS(v, ds) {
    const e = this.userParams.byName.get(v.name);
    if (!e) return;
    const dv = this.userParams.dv;
    for (const [c, b] of v.floats) if (ds.inputF[c] && b < e.size) ds.inputF[c][0] = dv.getFloat32(e.offset + b, true);
    for (const [c, b] of v.ints) if (ds.inputI[c] && b < e.size) ds.inputI[c][0] = dv.getInt32(e.offset + b, true);
  }

  _readInt(name, dflt) {
    const v = this.sysInfo.variables.get(name);
    if (!v || !v.ints.length) return dflt;
    return this.sysDS.inputI[v.ints[0][0]][0];
  }

  _readSpawnInfos(e) {
    const names = e.def.compiled?.SpawnAttributes || [];
    const out = e._spawnInfoScratch || (e._spawnInfoScratch = names.map(() => ({ count: 0, interpStartDt: 0, intervalDt: 0, spawnGroup: 0 })));
    names.forEach((n, k) => {
      const v = this.sysInfo.variables.get(n);
      const s = out[k];
      s.count = 0; s.interpStartDt = 0; s.intervalDt = 0; s.spawnGroup = 0;
      if (!v) return;
      for (const [c, b] of v.ints) { const x = this.sysDS.inputI[c][0]; if (b === 0) s.count = x; else if (b === 12) s.spawnGroup = x; }
      for (const [c, b] of v.floats) { const x = this.sysDS.inputF[c][0]; if (b === 4) s.interpStartDt = x; else if (b === 8) s.intervalDt = x; }
    });
    return out;
  }

  // ------------------------------------------------------------------------------------------------------------
  // parameters

  /** Write the current value of `name` into dv[off, off+size). Returns false when the name has no runtime source. */
  resolveParam(name, dv, off, size, emitter, ctx) {
    if (name.startsWith("User.")) {
      const e = this.userParams.byName.get(name);
      if (!e) return false;
      const n = Math.min(size, e.size);
      for (let k = 0; k < n; k += 4) dv.setUint32(off + k, this.userParams.dv.getUint32(e.offset + k, true), true);
      return true;
    }
    if (name === "Engine.ExecutionCount") {
      if (!ctx) return false;
      dv.setInt32(off, ctx.executionCount | 0, true);
      return true;
    }
    let v = this.sysInfo.variables.get(name);
    if (!v && emitter && name.startsWith("Emitter.")) v = this.sysInfo.variables.get(emitter.name + name.slice(7));
    if (v) {
      const F = this.sysDS.inputF, I = this.sysDS.inputI;
      for (const [c, b] of v.floats) if (b < size) dv.setFloat32(off + b, F[c][0], true);
      for (const [c, b] of v.ints) if (b < size) dv.setInt32(off + b, I[c][0], true);
      return true;
    }
    if (name.startsWith("NPC.")) {
      const o = this.world.collectionOverrides.get(name) || this.asset.npc.get(name);
      if (!o) return false;
      if (o.bytes) for (let k = 0; k < Math.min(size, o.bytes.length); k++) dv.setUint8(off + k, o.bytes[k]);
      else writeValue(dv, off, size, o.value, typeWords(o.type));
      return true;
    }
    return false;
  }

  _paramSlot(name, emitter) {
    if (name.startsWith("User.")) {
      const e = this.userParams.byName.get(name);
      return e ? { size: e.size, kinds: typeWords(e.type), type: e.type } : null;
    }
    let v = this.sysInfo.variables.get(name);
    if (!v && emitter && name.startsWith("Emitter.")) v = this.sysInfo.variables.get(emitter.name + name.slice(7));
    if (v) {
      const kinds = new Array(v.size >> 2).fill("f");
      for (const [, b] of v.ints) kinds[b >> 2] = "i";
      return { size: v.size, kinds, type: v.type };
    }
    if (name.startsWith("NPC.")) {
      const o = this.world.collectionOverrides.get(name) || this.asset.npc.get(name);
      if (!o) return null;
      const kinds = typeWords(o.type) || ["f"];
      return { size: o.bytes ? o.bytes.length : kinds.length * 4, kinds, type: o.type };
    }
    return null;
  }

  // ------------------------------------------------------------------------------------------------------------
  // data interfaces

  /** DI instance for a User DI parameter (shared by every script of the system). */
  userDataInterface(name) {
    if (this._userDIs.has(name)) return this._userDIs.get(name);
    const p = this.userDIParams.get(name);
    let inst = null;
    if (p) {
      const def = p.ref?.export != null ? this.def.dataInterfaces[String(p.ref.export)] : null;
      inst = this.createDI(def || { class: String(p.type).slice(6), name, props: {} }, { emitter: null, script: null, userParameter: name });
    }
    this._userDIs.set(name, inst);
    return inst;
  }

  /** Create a DI instance through the injected class map (null + counted when the class is missing). */
  createDI(def, { emitter = null, script = null, userParameter = null, parameterName = null } = {}) {
    if (!def) return null;
    const cls = this.world.dataInterfaces[def.class];
    if (!cls) {
      this.diStats.missingClasses.set(def.class, (this.diStats.missingClasses.get(def.class) || 0) + 1);
      return null;
    }
    const scope = {
      system: this, emitter, script, world: this.world.worldAdapter, library: this.library, niagaraWorld: this.world,
      userParameter, userObject: userParameter ? this.userObjects.get(userParameter) : undefined, parameterName: parameterName || userParameter,
    };
    try {
      const inst = cls.create(def, scope);
      if (inst) {
        inst.__class = def.class;
        this.dis.push(inst);
      }
      return inst || null;
    } catch (err) {
      this._diException({ __class: def.class }, "create", err);
      return null;
    }
  }

  /**
   * Canonical parameter name of a script DI slot (UE binds one DI object per parameter name to every script):
   * script.dataInterfaces[].name with "SetVariables_<GUID>." segments removed and "<E>.Emitter.X" -> "<E>.X";
   * a bare "Emitter.X" becomes "<owner emitter>.X".
   */
  canonicalDIName(d, ownerName) {
    let n = (d.name || d.vmName || "").replace(/(^|\.)SetVariables_[0-9A-Fa-f]{8,}\./g, "$1");
    const parts = n.split(".");
    if (parts.length > 2 && parts[1] === "Emitter" && this._emitterNames.has(parts[0])) n = parts[0] + "." + parts.slice(2).join(".");
    if (n.startsWith("Emitter.") && ownerName) n = ownerName + n.slice(7);
    return n;
  }

  /** name -> chosen def over every script of the system (a SetVariables_ definition wins, else the most props). */
  _diDefs() {
    if (this._diDefMap) return this._diDefMap;
    const m = new Map();
    for (const sc of Object.values(this.def.scripts)) {
      const ownerName = sc.owner?.emitter != null ? this.def.emitters[sc.owner.emitter]?.uniqueName : null;
      for (const d of sc.dataInterfaces || []) {
        const def = this.def.dataInterfaces[String(d.export)];
        if (!def) continue;
        const n = this.canonicalDIName(d, ownerName);
        const score = (/SetVariables_/.test(d.name || "") ? 1e6 : 0) + Object.keys(def.props || {}).length + (def.curve ? 1 : 0);
        const cur = m.get(n);
        if (!cur || score > cur.score) m.set(n, { def, score });
      }
    }
    return (this._diDefMap = m);
  }

  _ownerOf(name, fallback) {
    for (const e of this.emitters || []) if (e && name.startsWith(e.name + ".")) return e;
    return fallback && name.startsWith(fallback.name + ".") ? fallback : fallback || null;
  }

  /** DI instance for script.dataInterfaces[idx]: one per canonical parameter name (User.* = the user DI). */
  scriptDI(script, idx, emitter) {
    const d = script.dataInterfaces?.[idx];
    if (!d) return null;
    const vm = d.vmName || d.name || "";
    if (vm.startsWith("User.") || (d.name || "").startsWith("User.")) return this.userDataInterface(vm.startsWith("User.") ? vm : d.name);
    const ownerName = emitter?.name ?? (script.owner?.emitter != null ? this.def.emitters[script.owner.emitter]?.uniqueName : null);
    const name = this.canonicalDIName(d, ownerName);
    if (this._diCache.has(name)) return this._diCache.get(name);
    const def = this._diDefs().get(name)?.def || this.def.dataInterfaces[String(d.export)] || { class: String(d.type || "").replace(/^Class:/, ""), name: d.name, props: {} };
    const inst = this.createDI(def, { emitter: this._ownerOf(name, emitter), script, parameterName: name });
    this._diCache.set(name, inst);
    return inst;
  }

  /** The per-system FastPathLibrary instance (externals with no data interface). */
  fastPathDI() {
    if (this._fastPath !== undefined) return this._fastPath;
    const cls = this.world.dataInterfaces.FastPathLibrary;
    this._fastPath = null;
    if (cls) {
      try {
        this._fastPath = cls.create(null, { system: this, emitter: null, script: null, world: this.world.worldAdapter, library: this.library, niagaraWorld: this.world }) || null;
        if (this._fastPath) { this._fastPath.__class = "FastPathLibrary"; this.dis.push(this._fastPath); }
      } catch (err) { this._diException({ __class: "FastPathLibrary" }, "create", err); }
    } else this.diStats.missingClasses.set("FastPathLibrary", (this.diStats.missingClasses.get("FastPathLibrary") || 0) + 1);
    return this._fastPath;
  }

  /** VectorVM externals array for a script (undefined entries = missing -> zero outputs). */
  bindVmExternals(script, emitter) {
    return (script.externalFunctions || []).map((fi) => {
      const d = fi.dataInterface != null ? script.dataInterfaces?.[fi.dataInterface] : null;
      const cls = d ? String(d.type || "").replace(/^Class:/, "") : "FastPathLibrary";
      const inst = d ? this.scriptDI(script, fi.dataInterface, emitter) : fi.dataInterface == null ? this.fastPathDI() : null;
      let fn = null;
      if (inst && inst.cpu) {
        try { fn = inst.cpu(fi); } catch (err) { this._diException(inst, `cpu(${fi.name})`, err); }
      }
      if (!fn) {
        const k = `${inst ? inst.__class || cls : cls}.${fi.name}`;
        this.diStats.missingFunctions.set(k, (this.diStats.missingFunctions.get(k) || 0) + 1);
        return undefined;
      }
      return (call) => {
        try {
          fn(call);
        } catch (err) {
          this._diException(inst, fi.name, err);
          for (const o of call.outI) o.fill(0, 0, call.n);
        }
      };
    });
  }

  _diException(inst, what, err) {
    const k = `${inst?.__class || "?"}.${what}`;
    const m = this.diStats.exceptions;
    if (!m.has(k)) m.set(k, { count: 0, error: String(err?.message || err) });
    m.get(k).count++;
  }

  _exception(what, err) {
    if (this.stats.exceptions.length < 20) this.stats.exceptions.push({ what, error: err ? String(err?.stack || err) : what });
  }

  /** Emitter tick order: event sources and ParticleRead sources (DI props.EmitterName) tick before their readers. */
  _tickOrder() {
    const list = this.emitters.filter(Boolean);
    const byId = new Map(list.map((e) => [e.id, e]));
    for (const e of list) e.dependsOn = new Set();
    for (const sc of Object.values(this.def.scripts)) {
      const owner = sc.owner?.emitter != null ? this.emitters[sc.owner.emitter] : null;
      if (!owner) continue;
      for (const d of sc.dataInterfaces || []) {
        const src = this.def.dataInterfaces[String(d.export)]?.props?.EmitterName;
        if (src && src !== owner.name && src !== owner.handleName) owner.dependsOn.add(src);
      }
    }
    const order = [], seen = new Set();
    const visit = (e, stack) => {
      if (seen.has(e) || stack.has(e)) return;
      stack.add(e);
      for (const h of e.def.eventHandlers || []) {
        const src = byId.get(h.SourceEmitterID);
        if (src && src !== e) visit(src, stack);
      }
      for (const name of e.dependsOn || []) {
        const src = this.findEmitter(name);
        if (src && src !== e) visit(src, stack);
      }
      stack.delete(e);
      seen.add(e);
      order.push(e);
    };
    for (const e of list) visit(e, new Set());
    return order;
  }

  dispose() {
    for (const e of this.emitters) if (e) e.dispose();
    for (const inst of this.dis) {
      try { inst.dispose?.(); } catch (err) { this._diException(inst, "dispose", err); }
    }
    this.dis.length = 0;
  }
}
