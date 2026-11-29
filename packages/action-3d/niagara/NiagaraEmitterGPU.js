/**
 * NiagaraEmitterGPU.js — GPU-simulated emitter: runs the emitter's cooked SM5 compute shaders (DxbcToJs kernels) with
 * the recovered dispatch protocol (wukong-all/extract/B1Shader/README.md "GPU dispatch protocol").
 *
 * Particle buffers are component-major: float component c of instance i = F[c * cap + i] (same for ints); two buffers
 * (read / write) swap every tick. Per tick:
 *   1. spawn infos (Active only, caps, allocation.maxGPUParticlesSpawnPerFrame) packed into EmitterSpawnInfoOffsets /
 *      EmitterSpawnInfoParams (8 slots, offsets[k] = first spawn index of group k + 1, params = (IntervalDt,
 *      InterpStartDt, asint SpawnGroup, asint group start));
 *   2. RWInstanceCounts (world-shared uint buffer): [read slot] = live count (ReadInstanceCountOffset = -1 when 0),
 *      [write slot] = 0; threads = live + NumSpawnedInstances, numthreads 64, DispatchThreadIdToLinear.y = row width
 *      (dispatches over 65535 groups are split over Y); ComponentBufferSizeRead / Write = the buffers' capacities;
 *      the new count is read back from the write slot (the shader compacts with groupshared prefix sums + one atomic);
 *   3. persistent IDs (shaders binding FreeIDList / RWIDToIndexTable): before the dispatch the free list = IDs whose
 *      table entry is -1 (ascending, the table grown to live + spawn), then the table is reset to -1 and rebuilt by the
 *      shader; spawned IDs = FreeIDList[0 .. NumSpawned) (ParticleRead);
 *   4. simulation stages (permutations > 0) in order: particle stages run in place over the live count
 *      (ReadInstanceCountOffset = count slot, WriteInstanceCountOffset = -1); data-interface stages iterate
 *      iterationSize() of their IterationSource DI (SimulationStageIterationInfo = (-1, cells, iteration, iterations),
 *      DispatchThreadIdBounds); EnabledBinding / NumIterationsBinding / ExecuteBehavior (SimStart) honoured;
 *   5. StaticInputFloat is assembled per dispatch from the DIs' bind.appendStaticFloat(Float32Array) calls (reused when
 *      the same arrays are appended again); the External cbuffer comes from the abi index `external` (PREV_ copies
 *      after the current block, PREV_FNiagaraExternalParameters = view from the first PREV_ offset).
 *
 * DI GPU binding: for every shader DI the matching script DI slot (symbol == vmName with non-alphanumerics folded, else
 * the slot index) gives the DI instance; inst.gpu(abiDI, bind, frame) with
 *   bind = { shader (ABI shader), system, emitter, stage, setConst(field, value), setResource(field | {reg, base}, res),
 *            appendStaticFloat(Float32Array) -> element offset }
 * Unbound resources get 1×1 dummies matching their declaration; View.* / SceneTexturesStruct.* resource-table slots go
 * through world.resourceTableBinder(shader, bind, worldAdapter, frame) when set.
 *
 * gpuState (ParticleRead): {floatRes, intRes, idToIndexRes, strideFloat, strideInt, instanceCountOffset,
 *                           instanceCountsRes, spawnedIDsRes, numSpawned, acquireTag}
 */
import { ExecState, gpuExternalParams, packGpuSpawnInfos } from "./NiagaraParams.js";
import { NiagaraEmitterBase } from "./NiagaraEmitterBase.js";

const STRUCT_CB = {
  FNiagaraGlobalParameters: ["global", "cur"], PREV_FNiagaraGlobalParameters: ["global", "prev"],
  FNiagaraSystemParameters: ["system", "cur"], PREV_FNiagaraSystemParameters: ["system", "prev"],
  FNiagaraOwnerParameters: ["owner", "cur"], PREV_FNiagaraOwnerParameters: ["owner", "prev"],
  FNiagaraEmitterParameters: ["emitter", "cur"], PREV_FNiagaraEmitterParameters: ["emitter", "prev"],
};
const MAX_GROUPS = 65535;
const fold = (s) => String(s || "").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
const bare = (s) => String(s || "").replace(/^E[A-Za-z]+::/, "");

class GpuBuffer {
  constructor(nf, ni, cap) {
    this.nf = nf; this.ni = ni; this.cap = 0;
    this.floatRes = { kind: "buffer", format: "float", components: 1, data: new Float32Array(1) };
    this.intRes = { kind: "buffer", format: "sint", components: 1, data: new Int32Array(1) };
    this.views = null;
    this.ensure(cap, 0);
  }
  get F() { return this.floatRes.data; }
  get I() { return this.intRes.data; }
  ensure(cap, keep) {
    if (cap <= this.cap) return;
    const n = Math.max(64, Math.ceil(cap / 64) * 64, Math.ceil((this.cap * 1.5) / 64) * 64);
    const F = new Float32Array(Math.max(1, n * this.nf)), I = new Int32Array(Math.max(1, n * this.ni));
    if (keep) {
      for (let c = 0; c < this.nf; c++) F.set(this.F.subarray(c * this.cap, c * this.cap + keep), c * n);
      for (let c = 0; c < this.ni; c++) I.set(this.I.subarray(c * this.cap, c * this.cap + keep), c * n);
    }
    this.floatRes.data = F; this.intRes.data = I;
    this.cap = n;
    this.views = null;
  }
  componentViews() {
    if (!this.views) {
      const n = this.cap;
      this.views = {
        F: Array.from({ length: this.nf }, (_, c) => this.F.subarray(c * n, (c + 1) * n)),
        I: Array.from({ length: this.ni }, (_, c) => this.I.subarray(c * n, (c + 1) * n)),
      };
    }
    return this.views;
  }
}

/** 1×1 placeholder for a declared resource (DI missing). */
function dummyResource(dcl) {
  const m = /dcl_(?:resource|uav)_(\w+)(?:\s*\((\w+))?/.exec(dcl || "") || [];
  const type = m[1] || "buffer", fmt = m[2] || "float";
  const format = fmt === "sint" ? "sint" : fmt === "uint" ? "uint" : "float";
  const Arr = format === "sint" ? Int32Array : format === "uint" ? Uint32Array : Float32Array;
  if (type === "buffer" || type === "typed_buffer") return { kind: "buffer", format, components: 1, data: new Arr(4) };
  if (type === "raw") return { kind: "raw", data: new Uint32Array(64) };
  if (type === "structured") return { kind: "structured", stride: 4, data: new Uint32Array(64), counter: 0 };
  const dim = /texture(\w+)/.exec(type)?.[1] || "2d";
  const layers = dim === "cube" ? 6 : 1;
  return { kind: "texture", dim, width: 1, height: 1, depth: 1, layers, format, components: 4, mips: [new Arr(4 * layers)] };
}
const dummySampler = () => ({ filter: "linear", mipFilter: "linear", address: "clamp" });

export class NiagaraEmitterGPU extends NiagaraEmitterBase {
  constructor(system, h, index, gpu) {
    super(system, h, index);
    this.gpuAsset = gpu;
    this.entry = gpu.entry;
    const world = system.world;
    this.nf = this.entry.numFloatComponents ?? this.numFloat;
    this.ni = this.entry.numIntComponents ?? this.numInt;
    this.cur = new GpuBuffer(this.nf, this.ni, 64);
    this.next = new GpuBuffer(this.nf, this.ni, 64);
    const slots = world.allocInstanceCountSlots(2);
    this.slotRead = slots; this.slotWrite = slots + 1;
    this.maxSpawnPerFrame = h.allocation?.maxGPUParticlesSpawnPerFrame | 0;
    this.firstTick = true;
    this.numSpawned = 0;
    this.script = system.def.scripts[String(h.scripts?.gpuCompute)] || null;
    this.external = gpuExternalParams(this.entry.external, this.script?.executionParamStore?.data);
    this.externalU32 = this.external.u32;
    this.prevExternalU32 = this.external.prevBase >= 0 ? new Uint32Array(this.external.bytes.buffer, this.external.prevBase) : this.external.u32;
    this._resolve = (name, dv, off, size) => system.resolveParam(name, dv, off, size, this, null);
    // persistent IDs
    this.idTable = { kind: "buffer", format: "sint", components: 1, data: new Int32Array(0) };
    this.freeIds = { kind: "buffer", format: "sint", components: 1, data: new Int32Array(1) };
    this.spawnedIDsRes = { kind: "buffer", format: "sint", components: 1, data: new Int32Array(0) };
    this.idTableSize = 0;
    // script DI slots by folded name
    this._diSlots = new Map();
    (this.script?.dataInterfaces || []).forEach((d, k) => {
      this._diSlots.set(fold(d.vmName), k);
      this._diSlots.set(fold(d.name), k);
    });
    this.stages = gpu.shaders.map((s, k) => this._prepStage(s, k)).sort((a, b) => a.permutation - b.permutation);
    this.main = this.stages.find((s) => s.role === "particleSimulation") || this.stages[0];
    this.simStages = this.stages.filter((s) => s !== this.main);
    this.usesIDs = !!(this.main && (this.main.niag.FreeIDList?.bound || this.main.niag.RWIDToIndexTable?.bound));
    this.gpuState = {
      floatRes: this.cur.floatRes, intRes: this.cur.intRes, idToIndexRes: this.idTable, strideFloat: this.cur.cap, strideInt: this.cur.cap,
      instanceCountOffset: this.slotRead, instanceCountsRes: world.instanceCountsRes, spawnedIDsRes: this.spawnedIDsRes, numSpawned: 0, acquireTag: 0,
    };
    this.stats.cpuSimStagesSkipped = 0;
  }

  // ------------------------------------------------------------------------------------------------------------
  // setup

  _prepStage(s, k) {
    const sh = s.abi;
    const sys = this.system, lib = sys.library;
    const kernel = sh && s.dxbc ? lib.gpuKernel(sh.shaderHash, s.dxbc, sys.key) : null;
    const env = { cb: [], srv: [], uav: [], sampler: [] };
    const niag = sh?.niagara || {};
    const stage = {
      index: k, abi: sh, kernel, env, niag, permutation: sh?.permutation ?? k, role: sh?.role || "particleSimulation",
      meta: sh?.stage || {}, numThreads: sh?.numThreads || [64, 1, 1], globals: null, gI: null, gF: null,
      dis: [], staticParts: [], staticKey: [], staticRes: { kind: "buffer", format: "float", components: 1, data: new Float32Array(4) },
      staticLen: 0, cbSlots: new Map(), claimed: new Set(),
    };
    if (!sh) return stage;
    const E = sys.engine;
    for (const cb of sh.constantBuffers || []) {
      const bytes = Math.max(16, (cb.declaredRegisters || 0) * 16, ((cb.dxilSize || 0) + 15) & ~15);
      stage.cbSlots.set(cb.slot, cb);
      if (cb.name === "$Globals") {
        const buf = new ArrayBuffer(bytes);
        stage.globals = new Uint32Array(buf); stage.gI = new Int32Array(buf); stage.gF = new Float32Array(buf);
        env.cb[cb.slot] = stage.globals;
      } else if (STRUCT_CB[cb.name]) {
        const [which, when] = STRUCT_CB[cb.name];
        const blk = which === "emitter" ? E.emitters[this.index] : E[which];
        env.cb[cb.slot] = blk[when].u32;
      } else if (cb.name === "FNiagaraExternalParameters") env.cb[cb.slot] = this.externalU32;
      else if (cb.name === "PREV_FNiagaraExternalParameters") env.cb[cb.slot] = this.prevExternalU32;
      else if (cb.name === "View") env.cb[cb.slot] = sys.world.viewU32;
      else env.cb[cb.slot] = new Uint32Array(bytes >> 2);
    }
    if (!stage.globals) { const b = new ArrayBuffer(16); stage.globals = new Uint32Array(b); stage.gI = new Int32Array(b); stage.gF = new Float32Array(b); }
    // engine resources
    const R = (name) => (niag[name]?.bound ? niag[name] : null);
    if (R("InputFloat")) env.srv[niag.InputFloat.base] = this.cur.floatRes;
    if (R("InputInt")) env.srv[niag.InputInt.base] = this.cur.intRes;
    if (R("StaticInputFloat")) env.srv[niag.StaticInputFloat.base] = stage.staticRes;
    if (R("FreeIDList")) env.srv[niag.FreeIDList.base] = this.freeIds;
    if (niag.RWOutputFloat?.bound) env.uav[niag.RWOutputFloat.uav.base] = this.next.floatRes;
    if (niag.RWOutputInt?.bound) env.uav[niag.RWOutputInt.uav.base] = this.next.intRes;
    if (niag.RWInstanceCounts?.bound) env.uav[niag.RWInstanceCounts.uav.base] = sys.world.instanceCountsRes;
    if (niag.RWIDToIndexTable?.bound) env.uav[niag.RWIDToIndexTable.uav.base] = this.idTable;
    for (const k of Object.keys(env.srv)) stage.claimed.add("t" + k);
    for (const k of Object.keys(env.uav)) stage.claimed.add("u" + k);
    // data interfaces
    const ownerName = this.name;
    for (const d of sh.dataInterfaces || []) {
      let slot = this._diSlots.get(fold(d.symbol));
      if (slot == null) {
        const sd = this.script?.dataInterfaces?.[d.index];
        if (sd && String(sd.type || "").replace(/^Class:/, "") === d.class) slot = d.index;
      }
      const sd = slot != null ? this.script.dataInterfaces[slot] : null;
      const inst = sd ? sys.scriptDI(this.script, slot, this) : null;
      if (!inst || !inst.gpu) sys.diStats.gpuMissing.set(d.class, (sys.diStats.gpuMissing.get(d.class) || 0) + 1);
      const paramName = sd ? sys.canonicalDIName(sd, ownerName) : d.symbol;
      stage.dis.push({ abiDI: d, inst: inst && inst.gpu ? inst : inst, paramName, stageInfo: null });
    }
    // stage info objects per DI
    const src = stage.meta.IterationSource && stage.meta.IterationSource !== "None" ? stage.meta.IterationSource : null;
    const outs = new Set(stage.meta.OutputDestinations || []);
    for (const x of stage.dis) {
      const isSrc = !!src && x.paramName === src;
      x.stageInfo = { name: stage.meta.SimulationStageName || "", iterationSource: src || "None", isIterationSource: isSrc, isOutput: isSrc || outs.has(x.paramName) };
    }
    stage.iterationDI = src ? stage.dis.find((x) => x.paramName === src) || null : null;
    stage.iterationSourceName = src;
    stage.bind = this._makeBind(stage);
    return stage;
  }

  _makeBind(stage) {
    const self = this;
    return {
      shader: stage.abi, system: this.system, emitter: this, stage: null,
      setConst(field, value) { self._setConst(stage, field, value); },
      setResource(field, res) { self._setResource(stage, field, res); },
      appendStaticFloat(arr) {
        const off = stage.staticLen;
        stage.staticParts.push(arr);
        stage.staticLen += arr.length;
        return off;
      },
    };
  }

  _setConst(stage, field, value) {
    if (!field || field.bound === false || !field.size) return;
    const cbuf = (field.buffer | 0) === 0 ? stage.globals : stage.env.cb[field.buffer];
    if (!cbuf) return;
    const i32 = new Int32Array(cbuf.buffer, cbuf.byteOffset), f32 = new Float32Array(cbuf.buffer, cbuf.byteOffset);
    const w = field.offset >> 2, n = field.size >> 2;
    const isInt = /^(int|uint|bool)/.test(field.hlsl || "");
    if (typeof value === "number" || typeof value === "boolean") {
      if (isInt) i32[w] = Number(value) | 0; else f32[w] = Number(value);
    } else if (value instanceof Int32Array || value instanceof Uint32Array) {
      for (let j = 0; j < Math.min(n, value.length); j++) i32[w + j] = value[j] | 0;
    } else if (value instanceof Float32Array || value instanceof Float64Array) {
      for (let j = 0; j < Math.min(n, value.length); j++) f32[w + j] = value[j];
    } else if (value && value.length != null) {
      for (let j = 0; j < Math.min(n, value.length); j++) { if (isInt) i32[w + j] = value[j] | 0; else f32[w + j] = value[j]; }
    }
  }

  _setResource(stage, field, res) {
    if (!field) return;
    let reg = field.reg, base = field.base;
    if (!reg) {
      if (field.uav?.count) { reg = "u"; base = field.uav.base; }
      else if (field.srv?.count) { reg = "t"; base = field.srv.base; }
    }
    if (field.bound === false || base == null || !reg) return;
    const env = stage.env;
    if (reg === "t") env.srv[base] = res;
    else if (reg === "u") env.uav[base] = res;
    else if (reg === "s") env.sampler[base] = res;
    stage.claimed.add(reg + base);
  }

  // ------------------------------------------------------------------------------------------------------------
  // dispatch helpers

  _P(stage, name, value, isFloat = false) {
    const f = stage.niag[name];
    if (!f || !f.bound || f.buffer !== 0) return;
    if (isFloat) stage.gF[f.offset >> 2] = value; else stage.gI[f.offset >> 2] = value | 0;
  }
  _P3(stage, name, a, b, c) {
    const f = stage.niag[name];
    if (!f || !f.bound) return;
    const w = f.offset >> 2;
    stage.gI[w] = a | 0;
    if (f.size >= 8) stage.gI[w + 1] = b | 0;
    if (f.size >= 12) stage.gI[w + 2] = c | 0;
  }
  _P4(stage, name, a, b, c, d) {
    const f = stage.niag[name];
    if (!f || !f.bound) return;
    const w = f.offset >> 2;
    stage.gI[w] = a | 0; stage.gI[w + 1] = b | 0; stage.gI[w + 2] = c | 0; stage.gI[w + 3] = d | 0;
  }

  /** DI preStage + gpu binding + static buffer + resource table + dummies. */
  _bindStage(stage, frame) {
    stage.staticParts.length = 0;
    stage.staticLen = 0;
    stage.claimed.clear();
    for (const k of Object.keys(stage.env.srv)) if (stage.env.srv[k] && !stage.env.srv[k].__dummy) stage.claimed.add("t" + k);
    for (const k of Object.keys(stage.env.uav)) if (stage.env.uav[k] && !stage.env.uav[k].__dummy) stage.claimed.add("u" + k);
    const sys = this.system;
    for (const x of stage.dis) {
      if (!x.inst) continue;
      if (x.inst.preStage) { try { x.inst.preStage(x.stageInfo, frame); } catch (err) { sys._diException(x.inst, "preStage", err); } }
      if (x.inst.gpu) {
        stage.bind.stage = x.stageInfo;
        try { x.inst.gpu(x.abiDI, stage.bind, frame); } catch (err) { sys._diException(x.inst, "gpu", err); }
      }
    }
    // StaticInputFloat
    const parts = stage.staticParts;
    let same = parts.length === stage.staticKey.length;
    for (let i = 0; same && i < parts.length; i++) same = parts[i] === stage.staticKey[i];
    if (!same) {
      const data = new Float32Array(Math.max(4, stage.staticLen));
      let o = 0;
      for (const p of parts) { data.set(p, o); o += p.length; }
      stage.staticRes.data = data;
      stage.staticKey = parts.slice();
    }
    const sh = stage.abi;
    if (sh.resourceTable?.length && sys.world.resourceTableBinder) {
      const unclaimed = sh.resourceTable.some((e) => !stage.claimed.has(e.reg + e.slot));
      if (unclaimed) {
        try { sys.world.resourceTableBinder(sh, stage.bind, sys.world.worldAdapter, frame); } catch (err) { sys._diException({ __class: "ResourceTable" }, "bind", err); }
      }
    }
    for (const r of sh.srvs || []) if (!stage.env.srv[r.slot]) stage.env.srv[r.slot] = Object.assign(dummyResource(r.dcl), { __dummy: true });
    for (const r of sh.uavs || []) if (!stage.env.uav[r.slot]) stage.env.uav[r.slot] = Object.assign(dummyResource(r.dcl), { __dummy: true });
    for (const r of sh.samplers || []) if (!stage.env.sampler[r.slot]) stage.env.sampler[r.slot] = dummySampler();
  }

  _postStage(stage, frame) {
    for (const x of stage.dis) {
      if (x.inst?.postStage) { try { x.inst.postStage(x.stageInfo, frame); } catch (err) { this.system._diException(x.inst, "postStage", err); } }
    }
  }

  /** Run `threads` linear threads (1-D, split over Y beyond 65535 groups). */
  _dispatch(stage, threads, dims = null) {
    const [tx, ty, tz] = stage.numThreads;
    let gx, gy, gz;
    if (dims && (ty > 1 || tz > 1)) {
      gx = Math.ceil(dims[0] / tx); gy = Math.ceil(dims[1] / ty); gz = Math.ceil(dims[2] / tz);
      this._P3(stage, "DispatchThreadIdToLinear", 1, gx * tx, gx * tx * gy * ty);
    } else {
      const groups = Math.ceil(threads / (tx * ty * tz));
      gy = groups > MAX_GROUPS ? Math.ceil(groups / MAX_GROUPS) : 1;
      gx = Math.ceil(groups / gy);
      gz = 1;
      this._P3(stage, "DispatchThreadIdToLinear", 1, gx * tx, gx * tx * gy);
    }
    if (gx * gy * gz === 0) return;
    stage.kernel.dispatch(stage.env, gx, gy, gz);
    this.stats.dispatches++;
    this.stats.threads += gx * gy * gz * tx * ty * tz;
  }

  // ------------------------------------------------------------------------------------------------------------
  // tick

  tick(dt, frame) {
    if (this.complete) return;
    this.age += dt;
    this.tickCounter++;
    if (this.executionState === ExecState.InactiveClear) {
      this.count = 0;
      this.system.world.instanceCountsRes.data[this.slotRead] = 0;
      this._publish();
      this.checkCompletion();
      return;
    }
    const main = this.main;
    if (!main || !main.kernel) throw new Error(`GPU emitter ${this.name}: no compiled simulation kernel`);
    let room = this._room(this.count);
    if (this.maxSpawnPerFrame > 0) room = Math.min(room, this.maxSpawnPerFrame);
    const spawns = this.activeSpawnInfos(room);
    this.external.update(this._resolve);
    const counts = this.system.world.instanceCountsRes.data;
    const prev = this.count;
    const spawnTotal = packGpuSpawnInfos(spawns, spawnOffsets(main), spawnParams(main));
    let newCount = 0;
    if (prev + spawnTotal > 0) {
      const total = prev + spawnTotal;
      this.next.ensure(total, 0);
      if (this.usesIDs) this._prepareIDs(total, spawnTotal);
      this._P(main, "EmitterTickCounter", this.tickCounter);
      this._P(main, "NumSpawnedInstances", spawnTotal);
      this._P(main, "ComponentBufferSizeRead", this.cur.cap);
      this._P(main, "ComponentBufferSizeWrite", this.next.cap);
      this._P(main, "ReadInstanceCountOffset", prev > 0 ? this.slotRead : -1);
      this._P(main, "WriteInstanceCountOffset", this.slotWrite);
      this._P(main, "SimStart", this.firstTick ? 1 : 0);
      this._P4(main, "SimulationStageIterationInfo", -1, 0, 0, 1);
      counts[this.slotRead] = prev;
      counts[this.slotWrite] = 0;
      this._bindBuffers(main, this.cur, this.next);
      this._bindStage(main, frame);
      this._dispatch(main, total);
      this._postStage(main, frame);
      newCount = counts[this.slotWrite];
      this._swap();
    } else {
      counts[this.slotRead] = 0;
    }
    this.count = newCount;
    this.numSpawned = spawnTotal;
    if (this.simStages.length) this._runSimStages(frame);
    this.totalSpawned += spawnTotal;
    this.stats.spawned += spawnTotal;
    if (this.count > this.stats.maxLive) this.stats.maxLive = this.count;
    this.firstTick = false;
    this._publish();
    this.checkCompletion();
  }

  _room(n) {
    const sys = this.system;
    const sysRoom = sys.world.scalability.maxParticlesPerSystem - sys._liveParticles + this.count;
    return Math.max(0, Math.min(this.maxParticles, sysRoom) - n);
  }

  _bindBuffers(stage, input, output) {
    const n = stage.niag, env = stage.env;
    if (n.InputFloat?.bound) env.srv[n.InputFloat.base] = input.floatRes;
    if (n.InputInt?.bound) env.srv[n.InputInt.base] = input.intRes;
    if (n.RWOutputFloat?.bound) env.uav[n.RWOutputFloat.uav.base] = output.floatRes;
    if (n.RWOutputInt?.bound) env.uav[n.RWOutputInt.uav.base] = output.intRes;
  }

  _swap() {
    const b = this.cur; this.cur = this.next; this.next = b;
    const s = this.slotRead; this.slotRead = this.slotWrite; this.slotWrite = s;
  }

  _prepareIDs(total, spawnTotal) {
    let t = this.idTable.data;
    if (t.length < total) {
      const n = new Int32Array(Math.max(total, Math.ceil(t.length * 1.5)));
      n.fill(-1);
      n.set(t);
      this.idTable.data = t = n;
    }
    let free = this.freeIds.data;
    if (free.length < t.length) this.freeIds.data = free = new Int32Array(t.length);
    let k = 0;
    for (let id = 0; id < t.length; id++) if (t[id] === -1) free[k++] = id;
    for (let j = k; j < free.length; j++) free[j] = -1;
    if (this.spawnedIDsRes.data.length !== spawnTotal) this.spawnedIDsRes.data = new Int32Array(spawnTotal);
    this.spawnedIDsRes.data.set(free.subarray(0, Math.min(spawnTotal, k)));
    t.fill(-1);
  }

  _runSimStages(frame) {
    const counts = this.system.world.instanceCountsRes.data;
    for (const st of this.simStages) {
      if (!st.kernel) { this.stats.errors++; continue; }
      const m = st.meta;
      const beh = bare(m.ExecuteBehavior);
      if (beh === "OnSimulationReset" && !this.firstTick) continue;
      if (beh === "NotOnSimulationReset" && this.firstTick) continue;
      if (m.EnabledBinding && m.EnabledBinding !== "None") {
        const v = this.getParameter(m.EnabledBinding);
        if (v !== undefined && !v) continue;
      }
      let iters = m.NumIterations ?? 1;
      if (m.NumIterationsBinding && m.NumIterationsBinding !== "None") {
        const v = this.getParameter(m.NumIterationsBinding);
        if (typeof v === "number") iters = v | 0;
      }
      let cells = 0, dims = null;
      if (st.iterationSourceName) {
        const it = st.iterationDI?.inst;
        dims = it?.iterationSize ? it.iterationSize() : null;
        if (!dims) continue;
        cells = (dims[0] | 0) * ((dims[1] ?? 1) | 0) * ((dims[2] ?? 1) | 0);
        if (cells <= 0) continue;
      } else if (this.count <= 0) continue;
      for (let it = 0; it < iters; it++) {
        this._P(st, "EmitterTickCounter", this.tickCounter);
        this._P(st, "NumSpawnedInstances", 0);
        this._P(st, "ComponentBufferSizeRead", this.cur.cap);
        this._P(st, "ComponentBufferSizeWrite", this.cur.cap);
        this._P(st, "ReadInstanceCountOffset", this.slotRead);
        this._P(st, "WriteInstanceCountOffset", -1);
        this._P(st, "SimStart", this.firstTick ? 1 : 0);
        this._P(st, "SimulationStageNormalizedIterationIndex", iters > 1 ? it / (iters - 1) : 0, true);
        counts[this.slotRead] = this.count;
        if (st.iterationSourceName) {
          this._P4(st, "SimulationStageIterationInfo", -1, cells, it, iters);
          const [tx, ty, tz] = st.numThreads;
          if (ty > 1 || tz > 1) this._P3(st, "DispatchThreadIdBounds", dims[0], dims[1] ?? 1, dims[2] ?? 1);
          else {
            const groups = Math.ceil(cells / tx);
            const gy = groups > MAX_GROUPS ? Math.ceil(groups / MAX_GROUPS) : 1;
            this._P3(st, "DispatchThreadIdBounds", gy > 1 ? Math.ceil(groups / gy) * tx : cells, gy, 1);
          }
        } else this._P4(st, "SimulationStageIterationInfo", this.slotRead, this.count, it, iters);
        // particle stages run in place (each thread reads and writes its own index)
        this._bindBuffers(st, this.cur, this.cur);
        this._bindStage(st, frame);
        this._dispatch(st, st.iterationSourceName ? cells : this.count, dims);
        this._postStage(st, frame);
      }
    }
  }

  _publish() {
    const d = this.data;
    d.count = this.count;
    const v = this.cur.componentViews();
    d.floatComponents = v.F;
    d.intComponents = v.I;
    d.halfComponents = [];
    const g = this.gpuState;
    g.floatRes = this.cur.floatRes; g.intRes = this.cur.intRes; g.strideFloat = this.cur.cap; g.strideInt = this.cur.cap;
    g.instanceCountOffset = this.slotRead; g.numSpawned = this.numSpawned; g.acquireTag = this.tickCounter;
  }

  kill() {
    super.kill();
    const c = this.system.world.instanceCountsRes.data;
    c[this.slotRead] = 0;
  }

  dispose() {
    this.system.world.freeInstanceCountSlots(Math.min(this.slotRead, this.slotWrite), 2);
  }
}

function spawnOffsets(stage) {
  const f = stage.niag.EmitterSpawnInfoOffsets;
  return f?.bound ? stage.gI.subarray(f.offset >> 2, (f.offset >> 2) + 8) : new Int32Array(8);
}
function spawnParams(stage) {
  const f = stage.niag.EmitterSpawnInfoParams;
  return f?.bound ? stage.gI.subarray(f.offset >> 2, (f.offset >> 2) + 32) : new Int32Array(32);
}
