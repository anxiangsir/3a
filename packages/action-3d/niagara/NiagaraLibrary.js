/**
 * NiagaraLibrary.js — asset loading and kernel caches of the Niagara emulator.
 *
 *   const lib = new NiagaraLibrary({ fetch: diskFetch("…/extract/artifacts/vfx2") });   // Bun / Node
 *   const lib = new NiagaraLibrary({ fetch: httpFetch("/assets/vfx2/") });              // browser
 *   const asset = await lib.loadSystem("/Game/…/NG_X");   // or the raw stem "00Main.….NG_X", or a raw def object
 *   lib.warmup(asset)                                      // optional: compile every VM script + GPU kernel now
 *
 * fetch(relPath, kind) -> Promise<object | Uint8Array>   kind "json" | "bytes"; relative to the vfx2 artifact root:
 *   raw/<stem>.json, abi/bysystem/<stem>.json (or abi/index.json fallback), abi/<sm5MapHash>.json, shaders/<hash>.dxbc
 *
 * asset = { key, stem, def (raw system JSON), gpu: Map(emitterName -> {entry (abi index entry), abi (abi map JSON),
 *           shaders: [{abi shader, dxbc: Uint8Array}]}) , npc: Map(name -> {type, bytes}) }
 *
 *   lib.vmKernel(script)   -> VectorVM kernel, key = bytecode + external signature.
 *   lib.gpuKernel(hash, dxbc) -> DxbcToJs kernel, key = shader hash.
 *   lib.stats: {vmCompiled, vmCompileMs, vmFailures, gpuCompiled, gpuCompileMs, gpuFailures, ...}
 *   lib.diData: optional DI asset library (e.g. di/DIDataLibrary.js), constructor option `diData`; loadSystem awaits
 *               lib.diData.preloadForSystem(rawDef) when present; DIs reach it as scope.library.diData.
 */
import { decode, compileScript } from "./VectorVM.js";
import { compileKernel } from "./DxbcToJs.js";
import { b64ToBytes } from "./NiagaraParams.js";

export const keyToStem = (key) => key.replace(/^\/Game\//, "").replace(/^b1\/Content\//, "").replace(/\//g, ".");

/** Node / Bun fetch over a directory (uses node:fs dynamically so the module stays browser-safe). */
export function diskFetch(root) {
  let fsp = null;
  return async (rel, kind) => {
    fsp ||= await import("node:fs/promises");
    const p = root.replace(/[\\/]$/, "") + "/" + rel;
    const buf = await fsp.readFile(p);
    if (kind === "json") return JSON.parse(buf.toString("utf8"));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  };
}

/** HTTP fetch relative to a base URL. */
export function httpFetch(base) {
  const b = base.endsWith("/") ? base : base + "/";
  return async (rel, kind) => {
    const r = await fetch(b + rel);
    if (!r.ok) throw new Error(`${r.status} ${b + rel}`);
    return kind === "json" ? r.json() : new Uint8Array(await r.arrayBuffer());
  };
}

export class NiagaraLibrary {
  constructor({ fetch, abiIndexFallback = true, diData = null } = {}) {
    if (!fetch) throw new Error("NiagaraLibrary: fetch(relPath, kind) required");
    this.fetch = fetch;
    this.abiIndexFallback = abiIndexFallback;
    this.diData = diData;
    this.assets = new Map();
    this._abiMaps = new Map();
    this._dxbc = new Map();
    this._vm = new Map();
    this._gpu = new Map();
    this._abiIndex = null;
    this.stats = { vmCompiled: 0, vmCompileMs: 0, vmFailures: 0, gpuCompiled: 0, gpuCompileMs: 0, gpuFailures: 0, systemsLoaded: 0 };
    this.failures = []; // {kind, key, error}
  }

  /** Load a system: key "/Game/…", stem, or an already-parsed raw def. Loads GPU ABIs + DXBC for every GPU emitter. */
  async loadSystem(sys) {
    let def = typeof sys === "object" ? sys : null;
    const stem = def ? keyToStem(def.key) : sys.startsWith("/") || sys.startsWith("b1/") ? keyToStem(sys) : sys;
    if (this.assets.has(stem)) return this.assets.get(stem);
    def ||= await this.fetch(`raw/${stem}.json`, "json");
    const asset = { key: def.key, stem, def, gpu: new Map(), npc: new Map() };
    // parameter collections (NPC.*): the default instance store of each collection
    for (const pc of Object.values(def.parameterCollections || {})) {
      for (const e of pc.exports || []) {
        const ps = e.props?.ParameterStorage;
        if (!ps || !ps.parameters) continue;
        const data = b64ToBytes(ps.data);
        for (const p of ps.parameters) if (p.size != null && !String(p.type).startsWith("Class:")) asset.npc.set(p.name, { type: p.type, bytes: data.slice(p.offset, p.offset + p.size) });
      }
    }
    const gpuEmitters = def.emitters.filter((e) => e.found && e.enabled !== false && e.gpu);
    if (gpuEmitters.length) {
      const entries = await this._abiEntries(def.key, stem);
      await Promise.all(gpuEmitters.map(async (e) => {
        const entry = entries?.[e.name] || entries?.[e.uniqueName];
        if (!entry) { this.failures.push({ kind: "abiMissing", key: def.key, emitter: e.name }); return; }
        try {
          const abi = await this._abiMap(entry);
          const shaders = await Promise.all(entry.shaders.map(async (s) => {
            const sh = abi.shaders.find((x) => x.shaderHash === s.shaderHash && x.permutation === s.permutation) || abi.shaders.find((x) => x.shaderHash === s.shaderHash);
            return { abi: sh, dxbc: await this._dxbcBytes(s.shaderHash) };
          }));
          asset.gpu.set(e.name, { entry, abi, shaders });
        } catch (err) {
          this.failures.push({ kind: "abiLoad", key: def.key, emitter: e.name, error: String(err?.message || err) });
        }
      }));
    }
    if (this.diData?.preloadForSystem) {
      try { await this.diData.preloadForSystem(def); } catch (err) { this.failures.push({ kind: "diDataPreload", key: def.key, error: String(err?.message || err) }); }
    }
    this.assets.set(stem, asset);
    this.stats.systemsLoaded++;
    return asset;
  }

  /** Drop a loaded asset (kernels stay cached). */
  unload(stem) { this.assets.delete(stem); }

  async _abiEntries(key, stem) {
    try {
      const r = await this.fetch(`abi/bysystem/${stem}.json`, "json");
      return r.emitters;
    } catch (err) {
      if (!this.abiIndexFallback) return null;
    }
    if (!this._abiIndex) {
      const idx = await this.fetch("abi/index.json", "json");
      const m = new Map();
      for (const e of Object.values(idx.scripts)) {
        const k = e.systemKey.startsWith("b1/Content/") ? "/Game/" + e.systemKey.slice(11) : e.systemKey;
        if (!m.has(k)) m.set(k, {});
        m.get(k)[e.emitter] = e;
      }
      this._abiIndex = m;
    }
    return this._abiIndex.get(key) || null;
  }

  async _abiMap(entry) {
    const rel = entry.abi;
    let p = this._abiMaps.get(rel);
    if (!p) this._abiMaps.set(rel, (p = this.fetch(rel, "json")));
    return p;
  }

  async _dxbcBytes(hash) {
    let p = this._dxbc.get(hash);
    if (!p) this._dxbc.set(hash, (p = this.fetch(`shaders/${hash}.dxbc`, "bytes")));
    return p;
  }

  /** VectorVM kernel for a cooked script (null + failure record when it cannot be decoded / compiled). */
  vmKernel(script, key = "") {
    if (!script?.byteCode) return null;
    const sig = (script.externalFunctions || []).map((f) => `${f.inputs}/${f.outputs}`).join(",");
    const k = script.byteCode + "|" + sig;
    if (this._vm.has(k)) return this._vm.get(k);
    const t0 = performance.now();
    let kernel = null;
    try {
      const { instructions, error } = decode(b64ToBytes(script.byteCode), script.externalFunctions || []);
      if (error) throw new Error(`decode ${JSON.stringify(error)}`);
      kernel = compileScript({
        instructions, externalFunctions: script.externalFunctions || [],
        numTempRegisters: script.numTempRegisters, name: `${script.usage}_${script.export}`,
      });
      this.stats.vmCompiled++;
    } catch (err) {
      this.stats.vmFailures++;
      this.failures.push({ kind: "vmCompile", key, script: script.export, usage: script.usage, error: String(err?.message || err) });
    }
    this.stats.vmCompileMs += performance.now() - t0;
    this._vm.set(k, kernel);
    return kernel;
  }

  /** DxbcToJs kernel for a shader hash (dxbc bytes from loadSystem). */
  gpuKernel(hash, dxbc, key = "") {
    if (this._gpu.has(hash)) return this._gpu.get(hash);
    const t0 = performance.now();
    let kernel = null;
    try {
      kernel = compileKernel(dxbc);
      this.stats.gpuCompiled++;
    } catch (err) {
      this.stats.gpuFailures++;
      this.failures.push({ kind: "gpuCompile", key, shader: hash, error: String(err?.message || err) });
    }
    this.stats.gpuCompileMs += performance.now() - t0;
    this._gpu.set(hash, kernel);
    return kernel;
  }

  /** Compile every VM script and GPU kernel of an asset now. */
  warmup(asset) {
    for (const sc of Object.values(asset.def.scripts)) if (sc.byteCode) this.vmKernel(sc, asset.key);
    for (const g of asset.gpu.values()) for (const s of g.shaders) if (s.dxbc) this.gpuKernel(s.abi.shaderHash, s.dxbc, asset.key);
  }
}
