/**
 * NiagaraEmitterCPU.js — CPU-simulated emitter (UE FNiagaraEmitterInstance, CPUSim), running the cooked VectorVM
 * particle scripts.
 *
 * Per tick (UE 5.0 order):
 *   1. update script over the live particles: input = current buffer, output = the other buffer, dead particles are
 *      compacted out by acquireindex; event payloads written by the script go to its WriteDataSets (data sets 1..);
 *   2. spawn script once per spawn info with Count > 0 (Active emitters only; caps applied): the emitter's
 *      "<E>.SpawnInterval / InterpSpawnStartDt / SpawnGroup" and Engine.ExecutionCount are set in its External store,
 *      exec_index restarts at 0 per group, Emitter.TotalSpawnedParticles is the value at the start of the tick (same as
 *      the GPU path); interpolated emitters run ParticleSpawnScriptInterpolated with the PREV_ constant table;
 *   3. event handlers (sources tick first): SpawnedParticles = spawn N (random in [MinSpawnNumber, SpawnNumber] when
 *      bRandomSpawnNumber) per event then run the event script on them with the payload at inputOffset = event index;
 *      EveryParticle = event script over every particle once per event; SingleParticle = on particle #event index
 *      [INFERENCE];
 *   4. swap buffers; Inactive + empty -> Complete.
 * Persistent IDs: the VectorVM data-set binding keeps idTable / freeIds across ticks (acquire_id / update_id);
 * spawnedIDs lists the ID indices acquired this tick (ParticleRead), idAcquireTag = tick counter.
 * CPU simulation stages: none exist in the B1 data (all 57 emitters with stages are GPU); scripts listed in
 * scripts.simulationStages of a CPU emitter are counted in stats.cpuSimStagesSkipped.
 */
import { RandomStream } from "./VectorVM.js";
import { ExecState, ParticleConstantTable, cpuExternalParams, eventDataSetInfo, halfToFloatArray } from "./NiagaraParams.js";
import { NiagaraEmitterBase } from "./NiagaraEmitterBase.js";

class ParticleBuffer {
  constructor(nf, ni, nh, cap) {
    this.nf = nf; this.ni = ni; this.nh = nh; this.cap = 0;
    this.F = []; this.I = []; this.H = [];
    this.ensure(cap, 0);
  }
  /** grow to at least `cap` instances keeping the first `keep` */
  ensure(cap, keep) {
    if (cap <= this.cap) return;
    const n = Math.max(cap, Math.ceil(this.cap * 1.5), 16);
    const grow = (arr, C, len) => {
      for (let c = 0; c < len; c++) {
        const a = new C(n);
        if (arr[c] && keep) a.set(arr[c].subarray(0, keep));
        arr[c] = a;
      }
    };
    grow(this.F, Float32Array, this.nf);
    grow(this.I, Int32Array, this.ni);
    grow(this.H, Uint16Array, this.nh);
    this.cap = n;
  }
}

class EventBuffer {
  constructor(name, info, max) {
    this.name = name; this.info = info; this.max = max | 0;
    this.buf = new ParticleBuffer(info.numFloat, info.numInt, info.numHalf, 16);
    this.count = 0;
  }
}

const MODE = (m) => String(m || "").replace(/^EScriptExecutionMode::/, "");

export class NiagaraEmitterCPU extends NiagaraEmitterBase {
  constructor(system, h, index) {
    super(system, h, index);
    const scripts = system.def.scripts;
    this.random = new RandomStream((system.seed * 31 + index * 7919 + (h.randomSeed | 0)) | 0);
    this.cur = new ParticleBuffer(this.numFloat, this.numInt, this.numHalf, 16);
    this.next = new ParticleBuffer(this.numFloat, this.numInt, this.numHalf, 16);
    this.binding = {
      inputF: null, inputI: null, inputH: null, inputOffset: 0, outputF: null, outputI: null, outputH: null, outputOffset: 0, outputCount: 0,
      idTable: [], freeIds: [], numFreeIds: 0, maxUsedId: -1, idAcquireTag: 0,
    };
    this.idAcquireTag = 0;
    this.spawnedIDs = new Int32Array(0);
    const idVar = this.dsInfo.variables.get("ID");
    this._idComp = idVar && idVar.ints.length ? idVar.ints.find(([, b]) => b === 0)?.[0] ?? -1 : -1;
    this._tagComp = idVar && idVar.ints.length ? idVar.ints.find(([, b]) => b === 4)?.[0] ?? -1 : -1;

    // event generators of this emitter (payload layout + MaxEventsPerFrame)
    this.generators = new Map();
    for (const sp of [h.props?.SpawnScriptProps, h.props?.UpdateScriptProps]) {
      for (const g of sp?.EventGenerators || []) {
        if (!this.generators.has(g.ID)) this.generators.set(g.ID, new EventBuffer(g.ID, eventDataSetInfo(g.DataSetCompiledData || {}), g.MaxEventsPerFrame));
      }
    }
    const c = h.compiled || {};
    this.spawnParamNames = {
      interval: c.EmitterSpawnIntervalVar?.Name, interpStart: c.EmitterInterpSpawnStartDTVar?.Name, group: c.EmitterSpawnGroupVar?.Name,
    };
    this.ctx = { executionCount: 0 };
    this.spawnS = this._prep(scripts[String(h.scripts?.spawn)]);
    this.updateS = this._prep(scripts[String(h.scripts?.update)]);
    this.handlers = (h.eventHandlers || []).map((eh) => ({
      mode: MODE(eh.ExecutionMode), spawnNumber: eh.SpawnNumber | 0, minSpawnNumber: eh.MinSpawnNumber | 0, random: !!eh.bRandomSpawnNumber,
      maxEvents: eh.MaxEventsPerFrame | 0, sourceId: eh.SourceEmitterID, sourceEvent: eh.SourceEventName,
      S: this._prep(scripts[String(eh.script)]),
    }));
    this.stats.cpuSimStagesSkipped = (h.scripts?.simulationStages || []).length;
    this.stats.events = 0;
  }

  _prep(script) {
    if (!script || !script.byteCode) return null;
    const kernel = this.system.library.vmKernel(script, this.system.key);
    if (!kernel) return null;
    const interp = script.usage === "ParticleSpawnScriptInterpolated";
    const external = cpuExternalParams(script.executionParamStore, interp);
    const table = new ParticleConstantTable(script, external, interp);
    const writes = (script.vm?.WriteDataSets || []).map((w) => {
      const name = w.ID?.Name;
      let g = this.generators.get(name);
      if (!g) this.generators.set(name, (g = new EventBuffer(name, eventDataSetInfo(w), 0)));
      return g;
    });
    return {
      script, kernel, external, table, interp, writes, externals: this.system.bindVmExternals(script, this),
      dataSets: [this.binding, ...writes.map(() => null)],
    };
  }

  _resolve = (name, dv, off, size) => this.system.resolveParam(name, dv, off, size, this, this.ctx);

  _bindEvents(S, numInstances) {
    for (let k = 0; k < S.writes.length; k++) {
      const g = S.writes[k];
      g.buf.ensure(g.count + numInstances, g.count);
      const b = g.buf;
      S.dataSets[k + 1] = {
        inputF: b.F, inputI: b.I, inputH: b.H, inputOffset: 0, outputF: b.F, outputI: b.I, outputH: b.H,
        outputOffset: g.count, outputCount: 0, idTable: [], freeIds: [], numFreeIds: 0, maxUsedId: -1, idAcquireTag: 0,
      };
    }
  }

  _afterEvents(S) {
    for (let k = 0; k < S.writes.length; k++) {
      const g = S.writes[k];
      g.count += S.dataSets[k + 1].outputCount;
      if (g.max > 0 && g.count > g.max) g.count = g.max;
    }
  }

  _run(S, numInstances, inBuf, inOff, outBuf, outOff, extra) {
    const B = this.binding;
    B.inputF = inBuf.F; B.inputI = inBuf.I; B.inputH = inBuf.H; B.inputOffset = inOff;
    B.outputF = outBuf.F; B.outputI = outBuf.I; B.outputH = outBuf.H; B.outputOffset = outOff; B.outputCount = 0;
    this._bindEvents(S, numInstances);
    if (extra) S.dataSets[1] = extra;
    S.kernel.run({
      numInstances, startInstance: 0, constants: S.table.table, dataSets: S.dataSets, externals: S.externals,
      random: this.random, noise: this.system.world.noise,
    });
    if (!extra) this._afterEvents(S);
    return B.outputCount;
  }

  _setSpawnParams(S, info) {
    const X = S.external, P = this.spawnParamNames;
    if (P.interval) X.set(P.interval, info.intervalDt);
    if (P.interpStart) X.set(P.interpStart, info.interpStartDt);
    if (P.group) X.set(P.group, [info.spawnGroup | 0], ["i"]);
    X.set("Engine.ExecutionCount", [info.count | 0], ["i"]);
    S.table.refreshExternal();
  }

  /** Room for new particles (emitter cap, system cap). */
  _room(n) {
    const sysRoom = this.system.world.scalability.maxParticlesPerSystem - this.system._liveParticles + this.count;
    return Math.max(0, Math.min(this.maxParticles, sysRoom) - n);
  }

  tick(dt, frame) {
    if (this.complete) return;
    this.age += dt;
    this.tickCounter++;
    const sys = this.system, E = sys.engine;
    if (this.executionState === ExecState.InactiveClear) {
      this.count = 0;
      this._publish();
      this.checkCompletion();
      return;
    }
    this.idAcquireTag = this.binding.idAcquireTag = this.tickCounter;
    for (const g of this.generators.values()) g.count = 0;

    const spawns = this.activeSpawnInfos(this._room(this.count));
    let spawnTotal = 0;
    for (const s of spawns) spawnTotal += s.count;
    const cur = this.cur, next = this.next;
    next.ensure(this.count + spawnTotal, 0);

    // 1. update
    let n = 0;
    if (this.count > 0) {
      const U = this.updateS;
      if (U) {
        U.external.update(this._resolve);
        U.table.refresh(E, this.index);
        n = this._run(U, this.count, cur, 0, next, 0);
      } else {
        for (let c = 0; c < cur.nf; c++) next.F[c].set(cur.F[c].subarray(0, this.count));
        for (let c = 0; c < cur.ni; c++) next.I[c].set(cur.I[c].subarray(0, this.count));
        for (let c = 0; c < cur.nh; c++) next.H[c].set(cur.H[c].subarray(0, this.count));
        n = this.count;
      }
    }

    // 2. spawn
    const spawnStart = n;
    const S = this.spawnS;
    if (S) {
      let first = true;
      for (const info of spawns) {
        if (first) { S.external.update(this._resolve); S.table.refresh(E, this.index); first = false; }
        this.ctx.executionCount = info.count;
        this._setSpawnParams(S, info);
        n += this._run(S, info.count, next, n, next, n);
      }
    }

    // 3. events
    if (this.handlers.length) n = this._handleEvents(n, next, frame);

    // 4. swap
    const spawned = n - spawnStart;
    this.cur = next;
    this.next = cur;
    this.count = n;
    this.totalSpawned += Math.max(0, spawned);
    this.stats.spawned += Math.max(0, spawned);
    if (n > this.stats.maxLive) this.stats.maxLive = n;
    this._collectSpawnedIDs(spawnStart, n);
    this._publish();
    this.checkCompletion();
  }

  _handleEvents(n, buf, frame) {
    const sys = this.system, E = sys.engine;
    for (const h of this.handlers) {
      if (!h.S) continue;
      const src = sys.emitters.find((e) => e && e.id === h.sourceId);
      const g = src?.generators?.get(h.sourceEvent);
      if (!g || !g.count) continue;
      const numEvents = h.maxEvents > 0 ? Math.min(g.count, h.maxEvents) : g.count;
      this.stats.events += numEvents;
      const evDS = {
        inputF: g.buf.F, inputI: g.buf.I, inputH: g.buf.H, inputOffset: 0, outputF: [], outputI: [], outputH: [], outputOffset: 0, outputCount: 0,
        idTable: [], freeIds: [], numFreeIds: 0, maxUsedId: -1, idAcquireTag: 0,
      };
      h.S.external.update(this._resolve);
      h.S.table.refresh(E, this.index);
      if (h.mode === "SpawnedParticles") {
        const S = this.spawnS;
        if (!S) continue;
        S.external.update(this._resolve);
        S.table.refresh(E, this.index);
        for (let i = 0; i < numEvents; i++) {
          let cnt = h.spawnNumber;
          if (h.random) cnt = h.minSpawnNumber + Math.floor(this.random.frac() * (h.spawnNumber - h.minSpawnNumber + 1));
          if (this.executionState !== ExecState.Active) cnt = 0;
          cnt = Math.min(cnt, this._room(n));
          if (cnt <= 0) continue;
          buf.ensure(n + cnt, n);
          this.ctx.executionCount = cnt;
          this._setSpawnParams(S, { count: cnt, intervalDt: 0, interpStartDt: 0, spawnGroup: 0 });
          const got = this._run(S, cnt, buf, n, buf, n);
          evDS.inputOffset = i;
          const kept = this._run(h.S, got, buf, n, buf, n, evDS);
          n += kept;
        }
      } else if (h.mode === "EveryParticle") {
        for (let i = 0; i < numEvents && n > 0; i++) {
          evDS.inputOffset = i;
          n = this._run(h.S, n, buf, 0, buf, 0, evDS);
        }
      } else {
        // SingleParticle [INFERENCE]: event i runs on particle i
        for (let i = 0; i < numEvents && i < n; i++) {
          evDS.inputOffset = i;
          this._run(h.S, 1, buf, i, buf, i, evDS);
        }
      }
    }
    return n;
  }

  _collectSpawnedIDs(from, to) {
    if (this._idComp < 0 || to <= from) { if (this.spawnedIDs.length) this.spawnedIDs = new Int32Array(0); return; }
    const ids = this.cur.I[this._idComp], tags = this._tagComp >= 0 ? this.cur.I[this._tagComp] : null;
    const out = [];
    for (let i = from; i < to; i++) if (!tags || tags[i] === this.idAcquireTag) out.push(ids[i]);
    this.spawnedIDs = Int32Array.from(out);
  }

  _publish() {
    const d = this.data;
    d.count = this.count;
    d.floatComponents = this.cur.F;
    d.intComponents = this.cur.I;
    d.halfComponents = this.numHalf ? this.cur.H.map((h) => halfToFloatArray(h, this.count)) : [];
  }

  kill() {
    super.kill();
    for (const g of this.generators.values()) g.count = 0;
  }
}
