/**
 * NiagaraEmitterBase.js — state shared by CPU and GPU emitter instances; this object is what renderers and data
 * interfaces see as "the emitter":
 *   name (unique emitter name), handleName, index (handle index), gpu, def (raw emitter), system,
 *   data = {count, floatComponents: Float32Array[], intComponents: Int32Array[], halfComponents: Float32Array[]}
 *          (component arrays may be longer than count; GPU emitters expose views into their component-major buffer),
 *   layout (raw particleDataSet.variables), localSpace, ownerToWorld (THREE.Matrix4, UE local cm -> three world m),
 *   renderers (raw renderer objects), executionState (ExecState), complete, count, totalSpawned, age, tickCounter,
 *   getParameter(name) -> number | number[] | boolean | undefined  ("Emitter.X" = this emitter's "<name>.X"),
 *   findEmitter(name) -> emitter of the same system instance (unique or handle name),
 *   ParticleRead extras: CPU idAcquireTag + spawnedIDs (Int32Array of ID indices acquired in the last spawn, spawn order);
 *   GPU gpuState (see NiagaraEmitterGPU.js).
 */
import { ExecState, dataSetInfo } from "./NiagaraParams.js";

export class NiagaraEmitterBase {
  constructor(system, handle, index) {
    this.system = system;
    this.def = handle;
    this.index = index;
    this.name = handle.uniqueName || handle.name;
    this.handleName = handle.name;
    this.id = handle.id;
    this.gpu = !!handle.gpu;
    this.localSpace = !!handle.localSpace;
    this.renderers = handle.renderers || [];
    this.layout = handle.particleDataSet?.variables || [];
    this.dsInfo = dataSetInfo(handle.particleDataSet || { variables: [] });
    this.numFloat = this.dsInfo.numFloat;
    this.numInt = this.dsInfo.numInt;
    this.numHalf = this.dsInfo.numHalf;
    this.executionState = ExecState.Active;
    this.complete = false;
    this.spawnInfos = [];
    this.count = 0;
    this.totalSpawned = 0;
    this.age = 0;
    this.tickCounter = 0;
    this.instanceSeed = (Math.imul(system.seed ^ 0x9e3779b9, index + 1) ^ 0x5bd1e995) | 0;
    this.spawnCountScale = 1;
    this.maxParticles = system.world.scalability.maxParticlesPerEmitter;
    this.data = { count: 0, floatComponents: [], intComponents: [], halfComponents: [] };
    this.stats = { spawned: 0, maxLive: 0, ms: 0, ticks: 0, dispatches: 0, threads: 0, errors: 0, capped: 0 };
    this.lastError = null;
  }

  get ownerToWorld() { return this.system.ownerToWorld; }
  getParameter(name) { return this.system.getParameter(name, this); }
  findEmitter(name) { return this.system.findEmitter(name); }

  /** Apply the state the system script computed (Complete is sticky). */
  setExecutionState(state) {
    if (this.complete) return;
    this.executionState = state;
  }

  /** Inactive with no particles -> Complete (UE FNiagaraEmitterInstance completion). */
  checkCompletion() {
    if (this.complete) return true;
    if (this.executionState === ExecState.Complete || ((this.executionState === ExecState.Inactive || this.executionState === ExecState.InactiveClear) && this.count === 0)) {
      this.executionState = ExecState.Complete;
      this.complete = true;
    }
    return this.complete;
  }

  /** Spawn infos of this tick with Active gating and caps applied: [{count, interpStartDt, intervalDt, spawnGroup}]. */
  activeSpawnInfos(room) {
    if (this.executionState !== ExecState.Active) return [];
    const out = [];
    for (const s of this.spawnInfos) {
      if (!(s.count > 0)) continue;
      let c = s.count;
      if (c > room) { this.stats.capped += c - room; c = room; }
      if (c <= 0) continue;
      room -= c;
      out.push(c === s.count ? s : { ...s, count: c });
    }
    return out;
  }

  kill() {
    this.count = 0;
    this.data.count = 0;
    this.executionState = ExecState.Complete;
    this.complete = true;
  }

  dispose() {}
}
