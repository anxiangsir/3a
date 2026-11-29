// DataDIs.js — Niagara "data" data interfaces for the 3a Niagara emulator: curves, vector fields, textures, arrays,
// particle read, camera, emitter properties, fast path, debug draw, mesh renderer info, spline, and (DataGridDIs.js)
// the grid / render-target resources simulation stages iterate over. UE 5.0 semantics.
//
//   import { DataDataInterfaces } from ".../niagara/di/DataDIs.js";   // { [UE class name]: DIClass }
//   import { DIDataLibrary } from ".../niagara/di/DIDataLibrary.js";  // assets (vector fields, textures, mesh bounds)
//
// ============================================================================================================
//  CONTRACT (the wave's DI contract; refinements below are backward compatible)
// ============================================================================================================
//   DIClass.create(def, scope) -> inst          def = raw dataInterfaces[export] (or a User-parameter DI object)
//   inst.tick(frame)                             once per system tick before scripts (camera snapshot, GPU array sync)
//   inst.cpu(fnInfo) -> fn | null                VectorVM external (`(call) => void`, VectorVM.js header)
//   inst.gpu(abiDI, bind, frame)                 binds every *bound* ABI field of this DI (fields not bound are skipped)
//   inst.dispose()
//  Refinements:
//   - bind.setConst(field, value): value is a TypedArray (Float32Array = float bits, Int32Array/Uint32Array = int bits)
//     or a number; the core copies min(field.size/4, value.length) dwords (agreed with NiagaraCore).
//   - Assets come from `scope.library.diData` (or `scope.world.diData`): a DIDataLibrary, preloaded by the integrator with
//     `await lib.preloadForSystem(raw)` before the DIs are created. A missing asset behaves like UE with a null asset.
//   - FastPathLibrary: externals whose `dataInterface` is null (CalledVMExternalFunctions owned by the fast-path library,
//     only `FastMatrixToQuaternion` occurs) are served by `DataDataInterfaces.FastPathLibrary.create(null, scope)`.
//   - ParticleRead source emitters: scope.emitter.findEmitter(name) (scope.system.emitters by name for system scripts).
//     CPU reads use emitter.data / emitter.layout (+ emitter.spawnedIDs, emitter.idAcquireTag for Get ID At Spawn Index);
//     GPU reads use emitter.gpuState = {floatRes, intRes, idToIndexRes, strideFloat, strideInt, instanceCountOffset,
//     spawnedIDsRes, numSpawned, acquireTag}. An empty EmitterName reads the DI's own emitter [INFERENCE: B1 "SelfReader"
//     modules ship with an empty EmitterName].
//   - Shared state: UE binds one DI object per parameter (User.* via the system, Emitter.*/System.* via the instance
//     parameter store) to every script that names it. Array writes (SetArrayElem) are visible to other scripts only if
//     the core hands them the same inst (as it does for User DIs through scope.system.userDataInterface).
//   - EmitterProperties.SetFixedBounds writes `emitter.fixedBoundsOverride = {min, max} | null` on the bound emitter.
//   - MeshRendererInfo reads the renderer from scope.system.emitters[*].renderers (raw renderer objects, by export).
//   - Grid / RT DIs: see DataGridDIs.js (preStage / postStage / iterationSize hooks, `inst.texture`).
//
// Numerics: float32 rounding after every float op (Math.fround), UE FMath::Clamp (NaN -> max) and FMath::Lerp (a+t*(b-a)).
// Bool outputs are Niagara bools (true = -1). Units: UE (cm, Z up).

import { GridDataInterfaces } from "./DataGridDIs.js";

const fr = Math.fround;
const ueClamp = (x, lo, hi) => (x < lo ? lo : x < hi ? x : hi);

function libOf(scope) {
  return scope?.library?.diData ?? scope?.world?.diData ?? null;
}
const num = (v) => (typeof v === "number" ? v : v === "NaN" ? NaN : v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : Number(v) || 0);

// Shared empty / black resources (D3D robust reads of an empty buffer return 0).
const EMPTY = {
  float: { kind: "buffer", format: "float", components: 1, data: new Float32Array(1), count: 0 },
  sint: { kind: "buffer", format: "sint", components: 1, data: new Int32Array(1), count: 0 },
  half: { kind: "buffer", format: "half", components: 1, data: new Uint16Array(1), count: 0 },
};
const BLACK_2D = { kind: "texture", dim: "2d", width: 1, height: 1, format: "float", components: 4, mips: [new Float32Array(4)] };
const BLACK_3D = { kind: "texture", dim: "3d", width: 1, height: 1, depth: 1, format: "float", components: 4, mips: [new Float32Array(4)] };
const POINT_CLAMP = { filter: "point", mipFilter: "point", address: "clamp" };
export const DI_EMPTY = { ...EMPTY, BLACK_2D, BLACK_3D, POINT_CLAMP };

/** Calls fn(field) for every bound field of an ABI DI entry, keyed by name. */
function eachBound(abiDI, handlers, bind) {
  for (const f of abiDI.fields || []) {
    if (!f.bound) continue;
    const h = handlers[f.name];
    if (h) h(f);
    else bind.unhandled?.(f);
  }
}

// ============================================================================================================
//  Curves (Curve, Vector2DCurve, VectorCurve, Vector4Curve, ColorCurve)
// ============================================================================================================
const CURVE_CHANNELS = {
  NiagaraDataInterfaceCurve: 1,
  NiagaraDataInterfaceVector2DCurve: 2,
  NiagaraDataInterfaceVectorCurve: 3,
  NiagaraDataInterfaceVector4Curve: 4,
  NiagaraDataInterfaceColorCurve: 4,
};
const CURVE_FUNCS = { SampleCurve: 1, SampleVector2DCurve: 2, SampleVectorCurve: 3, SampleVector4Curve: 4, SampleColorCurve: 4 };

export class CurveDI {
  static create(def, scope) {
    return new CurveDI(def, scope);
  }
  constructor(def) {
    const c = def?.curve;
    const p = def?.props || {};
    this.channels = c?.channels ?? CURVE_CHANNELS[def?.class] ?? 1;
    // No cooked LUT: an empty FRichCurve evaluates to 0 everywhere (UE builds a LUT of zeros).
    // Empty / missing LUT (cooked `lut: []`, numSamples 0): treated as one sample of zeros per channel.
    const lut = c?.lut?.length >= this.channels ? c.lut : new Array(this.channels).fill(0);
    this.lut = Float32Array.from(lut.map(num));
    const samples = Math.max(1, Math.floor(this.lut.length / this.channels));
    this.numSamples = samples;
    this.minTime = fr(num(c?.minTime ?? p.LUTMinTime ?? 0));
    this.maxTime = fr(num(c?.maxTime ?? p.LUTMaxTime ?? 1));
    this.invTimeRange = fr(num(c?.invTimeRange ?? p.LUTInvTimeRange ?? 1));
    this.numMinusOne = fr(samples - 1);
  }
  /** UE5.0 UNiagaraDataInterfaceCurveBase LUT sampling (SampleCurveInternal<true>), channel c. */
  sample(x, c = 0) {
    const nm1 = this.numMinusOne;
    let rx = fr(fr(x - this.minTime) * this.invTimeRange);
    rx = fr(ueClamp(rx, 0, 1) * nm1);
    const prev = Math.floor(rx);
    const next = prev < nm1 ? prev + 1 : prev;
    const t = fr(rx - prev);
    const N = this.channels;
    const a = this.lut[prev * N + c];
    const b = this.lut[next * N + c];
    return fr(a + fr(t * fr(b - a)));
  }
  cpu(fnInfo) {
    const outs = CURVE_FUNCS[fnInfo.name];
    if (!outs) return null;
    const n = Math.min(fnInfo.outputs ?? outs, this.channels);
    return (call) => {
      const x = call.inF[0];
      for (let i = 0; i < call.n; i++) {
        const xi = x[i];
        for (let c = 0; c < n; c++) call.outF[c][i] = this.sample(xi, c);
      }
    };
  }
  gpu(abiDI, bind) {
    let offset = -1;
    eachBound(abiDI, {
      MinTime: (f) => bind.setConst(f, new Float32Array([this.minTime])),
      MaxTime: (f) => bind.setConst(f, new Float32Array([this.maxTime])),
      InvTimeRange: (f) => bind.setConst(f, new Float32Array([this.invTimeRange])),
      CurveLUTNumMinusOne: (f) => bind.setConst(f, new Float32Array([this.numMinusOne])),
      LUTOffset: (f) => {
        if (offset < 0) offset = bind.appendStaticFloat(this.lut);
        bind.setConst(f, new Int32Array([offset]));
      },
      CurveLUT: (f) => bind.setResource(f, { kind: "buffer", format: "float", components: 1, data: this.lut }),
    }, bind);
  }
}

// ============================================================================================================
//  VectorField
// ============================================================================================================
export class VectorFieldDI {
  static create(def, scope) {
    return new VectorFieldDI(def, scope);
  }
  constructor(def, scope) {
    const p = def?.props || {};
    this.fieldKey = p.Field?.path ?? null;
    // UE5.0 defaults bTileX/Y/Z = false (the census serializes them in 14,384 of 14,388 DIs).
    this.tiling = [p.bTileX ? 1 : 0, p.bTileY ? 1 : 0, p.bTileZ ? 1 : 0];
    this.field = this.fieldKey ? libOf(scope)?.vectorField(this.fieldKey) ?? null : null;
    this.missingAsset = !!this.fieldKey && !this.field;
  }
  /**
   * CPU trilinear sample (UVectorFieldStatic::FilteredSample), UE units in, field units out.
   * Voxel centres at (i + 0.5) / Size of the bounds; tiled axes wrap the voxel index, others clamp it
   * [INFERENCE: the half-voxel convention is the one the GPU volume-texture sample uses, so CPU == GPU on tiled axes].
   */
  sample(x, y, z, out) {
    const f = this.field;
    if (!f || !f.allowCPUAccess) {
      out[0] = out[1] = out[2] = 0;
      return out;
    }
    const [sx, sy, sz] = f.size;
    const mn = f.boundsMin;
    const mx = f.boundsMax;
    const v = f.voxels;
    const p = [x, y, z];
    const size = [sx, sy, sz];
    const i0 = [0, 0, 0];
    const i1 = [0, 0, 0];
    const fr3 = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      const uvw = fr(fr(p[a] - mn[a]) / fr(mx[a] - mn[a]));
      const coord = fr(fr(uvw * size[a]) - 0.5);
      const fl = Math.floor(coord);
      fr3[a] = fr(coord - fl);
      const n = size[a];
      if (this.tiling[a]) {
        i0[a] = ((fl % n) + n) % n;
        i1[a] = (((fl + 1) % n) + n) % n;
      } else {
        i0[a] = fl < 0 ? 0 : fl > n - 1 ? n - 1 : fl;
        i1[a] = fl + 1 < 0 ? 0 : fl + 1 > n - 1 ? n - 1 : fl + 1;
      }
    }
    const idx = (ix, iy, iz) => ((iz * sy + iy) * sx + ix) * 4;
    const [fx, fy, fz] = fr3;
    for (let c = 0; c < 3; c++) {
      const lerp = (a, b, t) => fr(a + fr(t * fr(b - a)));
      const c00 = lerp(v[idx(i0[0], i0[1], i0[2]) + c], v[idx(i1[0], i0[1], i0[2]) + c], fx);
      const c10 = lerp(v[idx(i0[0], i1[1], i0[2]) + c], v[idx(i1[0], i1[1], i0[2]) + c], fx);
      const c01 = lerp(v[idx(i0[0], i0[1], i1[2]) + c], v[idx(i1[0], i0[1], i1[2]) + c], fx);
      const c11 = lerp(v[idx(i0[0], i1[1], i1[2]) + c], v[idx(i1[0], i1[1], i1[2]) + c], fx);
      out[c] = lerp(lerp(c00, c10, fy), lerp(c01, c11, fy), fz);
    }
    return out;
  }
  cpu(fnInfo) {
    if (fnInfo.name === "SampleField" || fnInfo.name === "SampleVectorField") {
      const o = [0, 0, 0];
      return (call) => {
        const [X, Y, Z] = call.inF;
        for (let i = 0; i < call.n; i++) {
          this.sample(X[i], Y[i], Z[i], o);
          call.outF[0][i] = o[0];
          call.outF[1][i] = o[1];
          call.outF[2][i] = o[2];
        }
      };
    }
    const f = this.field;
    const vec = (vals) => (call) => {
      for (let i = 0; i < call.n; i++) for (let c = 0; c < vals.length; c++) call.outF[c][i] = vals[c];
    };
    if (fnInfo.name === "GetVectorFieldTilingAxes") return vec(this.tiling);
    if (fnInfo.name === "GetVectorFieldDimensions") return vec(f ? f.size : [1, 1, 1]);
    if (fnInfo.name === "GetVectorFieldBounds") return vec(f ? [...f.boundsMin, ...f.boundsMax] : [0, 0, 0, 0, 0, 0]);
    return null;
  }
  gpu(abiDI, bind) {
    const f = this.field;
    eachBound(abiDI, {
      // UE5.0 binds a bilinear wrap sampler regardless of the tiling flags and the HLSL samples (p-Min)/(Max-Min)
      // directly (the census DXBC never reads TilingAxes) [INFERENCE: sampler state recalled, not in the data].
      VectorFieldSampler: (fl) => bind.setResource(fl, { filter: "linear", mipFilter: "point", address: "wrap" }),
      VectorFieldTexture: (fl) => bind.setResource(fl, f ? f.texture : BLACK_3D),
      TilingAxes: (fl) => bind.setConst(fl, new Float32Array(this.tiling)),
      Dimensions: (fl) => bind.setConst(fl, new Float32Array(f ? f.size : [1, 1, 1])),
      MinBounds: (fl) => bind.setConst(fl, new Float32Array(f ? f.boundsMin : [0, 0, 0])),
      MaxBounds: (fl) => bind.setConst(fl, new Float32Array(f ? f.boundsMax : [1, 1, 1])),
    }, bind);
  }
}

// ============================================================================================================
//  Texture (GPU only in the data; CPU functions are absent from UE5.0's Texture DI except GetTextureDimensions)
// ============================================================================================================
export class TextureDI {
  static create(def, scope) {
    return new TextureDI(def, scope);
  }
  constructor(def, scope) {
    this.textureKey = def?.props?.Texture?.path ?? null;
    this.texture = this.textureKey ? libOf(scope)?.texture(this.textureKey) ?? null : null;
    this.missingAsset = !!this.textureKey && !this.texture;
  }
  cpu(fnInfo) {
    if (fnInfo.name !== "GetTextureDimensions") return null;
    const w = this.texture ? this.texture.width : 0;
    const h = this.texture ? this.texture.height : 0;
    return (call) => {
      for (let i = 0; i < call.n; i++) {
        call.outF[0][i] = w;
        call.outF[1][i] = h;
      }
    };
  }
  gpu(abiDI, bind) {
    const t = this.texture;
    eachBound(abiDI, {
      // Null texture: UE binds GBlackTexture with a point/clamp sampler [INFERENCE].
      Texture: (f) => bind.setResource(f, t ? t.res : BLACK_2D),
      TextureSampler: (f) => bind.setResource(f, t ? t.sampler : POINT_CLAMP),
      TextureSize: (f) => bind.setConst(f, new Float32Array(t ? [t.width, t.height] : [0, 0])),
    }, bind);
  }
}

// ============================================================================================================
//  Arrays (Float, Float2, Float3, Float4, Color, Quat, Int32, Bool)
// ============================================================================================================
// prop: serialized array; keys: struct member order; int: int32 storage; gpuComponents: channels of the HLSL buffer
// element (DXIL: Float3 is Buffer<float> with 3 scalars per element, Float2 Buffer<float2>, Color Buffer<float4>).
const ARRAY_TYPES = {
  NiagaraDataInterfaceArrayFloat: { prop: "FloatData", keys: null, n: 1, gpuComponents: 1 },
  NiagaraDataInterfaceArrayFloat2: { prop: "FloatData", keys: ["X", "Y"], n: 2, gpuComponents: 2 },
  NiagaraDataInterfaceArrayFloat3: { prop: "FloatData", keys: ["X", "Y", "Z"], n: 3, gpuComponents: 1 },
  NiagaraDataInterfaceArrayFloat4: { prop: "FloatData", keys: ["X", "Y", "Z", "W"], n: 4, gpuComponents: 4 },
  NiagaraDataInterfaceArrayColor: { prop: "ColorData", keys: ["R", "G", "B", "A"], n: 4, gpuComponents: 4 },
  NiagaraDataInterfaceArrayQuat: { prop: "QuatData", keys: ["X", "Y", "Z", "W"], n: 4, gpuComponents: 4 },
  NiagaraDataInterfaceArrayInt32: { prop: "IntData", keys: null, n: 1, gpuComponents: 1, int: true },
  NiagaraDataInterfaceArrayBool: { prop: "BoolData", keys: null, n: 1, gpuComponents: 1, int: true, bool: true },
};

export class ArrayDI {
  static create(def, scope) {
    return new ArrayDI(def, scope);
  }
  constructor(def) {
    const t = ARRAY_TYPES[def?.class] ?? ARRAY_TYPES.NiagaraDataInterfaceArrayFloat;
    this.type = t;
    const src = def?.props?.[t.prop] ?? [];
    const n = t.n;
    const Arr = t.int ? Int32Array : Float32Array;
    this.data = new Arr(src.length * n);
    src.forEach((e, i) => {
      if (t.keys) t.keys.forEach((k, c) => (this.data[i * n + c] = num(e?.[k])));
      else this.data[i] = t.bool ? (e ? -1 : 0) : num(e);
    });
    this.length = src.length;
    this._gpu = null;
  }
  get(i, c) {
    return this.data[i * this.type.n + c];
  }
  cpu(fnInfo) {
    const n = this.type.n;
    const int = !!this.type.int;
    switch (fnInfo.name) {
      case "Length":
      case "Num":
        return (call) => {
          for (let i = 0; i < call.n; i++) call.outI[0][i] = this.length;
        };
      case "IsValidIndex":
        return (call) => {
          for (let i = 0; i < call.n; i++) {
            const k = call.inI[1][i];
            call.outI[0][i] = k >= 0 && k < this.length ? -1 : 0;
          }
        };
      case "LastIndex":
        return (call) => {
          for (let i = 0; i < call.n; i++) call.outI[0][i] = this.length - 1;
        };
      case "Get":
        // UE5.0 FNDIArrayImplHelper::VMGetValue: index clamped to [0, Num-1]; empty array -> default (0).
        return (call) => {
          const idx = call.inI[1];
          const out = int ? call.outI : call.outF;
          for (let i = 0; i < call.n; i++) {
            const len = this.length;
            if (len > 0) {
              const k = ueClamp(idx[i], 0, len - 1);
              for (let c = 0; c < n; c++) out[c][i] = this.data[k * n + c];
            } else for (let c = 0; c < n; c++) out[c][i] = 0;
          }
        };
      case "SetArrayElem":
        // (Array, SkipSet, Index, Value): writes only valid indices when SkipSet is false.
        return (call) => {
          const skip = call.inI[1];
          const idx = call.inI[2];
          const vals = int ? call.inI : call.inF;
          for (let i = 0; i < call.n; i++) {
            const k = idx[i];
            if (skip[i] !== 0 || k < 0 || k >= this.length) continue;
            for (let c = 0; c < n; c++) this.data[k * n + c] = vals[3 + c][i];
            this._gpu = null;
          }
        };
      default:
        return null;
    }
  }
  gpu(abiDI, bind) {
    const t = this.type;
    if (!this._gpu) {
      this._gpu = this.length
        ? { kind: "buffer", format: t.int ? "sint" : "float", components: t.gpuComponents, data: this.data, count: (this.length * t.n) / t.gpuComponents }
        : t.int ? EMPTY.sint : EMPTY.float;
    }
    eachBound(abiDI, {
      ArrayBuffer: (f) => bind.setResource(f, this._gpu),
      // (Num, Num-1): the shaders clamp the index with imin(index, .y) and scale random picks by .x.
      ArrayBufferParams: (f) => bind.setConst(f, new Int32Array([this.length, this.length - 1])),
    }, bind);
  }
}

// ============================================================================================================
//  ParticleRead
// ============================================================================================================
const INT_TYPES = new Set(["Int", "Int32", "Bool", "ID"]);

function layoutVars(emitter) {
  const l = emitter?.layout;
  return Array.isArray(l) ? l : l?.variables ?? [];
}
function findVar(emitter, name) {
  const lname = name.toLowerCase();
  return layoutVars(emitter).find((v) => v.name.toLowerCase() === lname) ?? null;
}

export class ParticleReadDI {
  static create(def, scope) {
    return new ParticleReadDI(def, scope);
  }
  constructor(def, scope) {
    this.emitterName = def?.props?.EmitterName ?? "";
    this.scope = scope;
  }
  source() {
    const s = this.scope;
    if (!this.emitterName) return s.emitter ?? null;
    if (s.emitter?.findEmitter) return s.emitter.findEmitter(this.emitterName) ?? null;
    return s.system?.emitters?.find((e) => e.name === this.emitterName || e.uniqueName === this.emitterName) ?? null;
  }
  count(src) {
    return src?.data?.count ?? 0;
  }
  /** Spawned IDs of the source's last tick: explicit, else particles carrying the newest acquire tag (spawn order). */
  spawnedIDs(src) {
    if (!src) return { ids: [], tag: 0 };
    if (src.spawnedIDs) return { ids: src.spawnedIDs, tag: src.idAcquireTag ?? 0 };
    const v = findVar(src, "ID");
    if (!v || !src.data) return { ids: [], tag: 0 };
    const idx = src.data.intComponents[v.intStart];
    const tags = src.data.intComponents[v.intStart + 1];
    const n = src.data.count;
    let tag = src.idAcquireTag;
    if (tag == null) {
      tag = -Infinity;
      for (let i = 0; i < n; i++) if (tags[i] > tag) tag = tags[i];
    }
    const ids = [];
    for (let i = 0; i < n; i++) if (tags[i] === tag) ids.push(idx[i]);
    return { ids, tag: tag === -Infinity ? 0 : tag };
  }
  cpu(fnInfo) {
    const name = fnInfo.name;
    const attr = (fnInfo.FunctionSpecifiers || []).find((s) => s.Key === "Attribute")?.Value;
    if (name === "Get Num Particles") {
      return (call) => {
        const c = this.count(this.source());
        for (let i = 0; i < call.n; i++) call.outI[0][i] = c;
      };
    }
    if (name === "Get Num Spawned Particles") {
      return (call) => {
        const c = this.spawnedIDs(this.source()).ids.length;
        for (let i = 0; i < call.n; i++) call.outI[0][i] = c;
      };
    }
    if (name === "Get ID At Spawn Index" || name === "Get Spawned ID At Index") {
      return (call) => {
        const { ids, tag } = this.spawnedIDs(this.source());
        const si = call.inI[1];
        for (let i = 0; i < call.n; i++) {
          const k = si[i];
          const ok = k >= 0 && k < ids.length;
          call.outI[0][i] = ok ? -1 : 0;
          call.outI[1][i] = ok ? ids[k] : -1;
          call.outI[2][i] = ok ? tag : -1;
        }
      };
    }
    const m = /^Get (\w+) By (Index|ID)$/.exec(name);
    if (!m || !attr) return null;
    const type = m[1];
    const byID = m[2] === "ID";
    const nComp = (fnInfo.outputs ?? 2) - 1;
    const isInt = INT_TYPES.has(type);
    // inputs: userPtr, particle index | userPtr, ID.Index, ID.AcquireTag; outputs: Valid, value components
    return (call) => {
      const src = this.source();
      const v = src ? findVar(src, attr) : null;
      const comps = v ? (isInt ? v.numInt : v.numFloat) : 0;
      const ok = v && comps >= nComp;
      const n = this.count(src);
      const arrs = ok ? (isInt ? src.data.intComponents : src.data.floatComponents) : null;
      const start = ok ? (isInt ? v.intStart : v.floatStart) : 0;
      const out = isInt ? call.outI : call.outF;
      let idToIndex = null;
      if (byID && ok) idToIndex = this._idMap(src);
      for (let i = 0; i < call.n; i++) {
        let p;
        if (byID) {
          const e = idToIndex?.get(call.inI[1][i]);
          p = e && e.tag === call.inI[2][i] ? e.index : -1;
        } else p = call.inI[1][i];
        const valid = ok && p >= 0 && p < n;
        call.outI[0][i] = valid ? -1 : 0;
        for (let c = 0; c < nComp; c++) out[1 + c][i] = valid ? arrs[start + c][p] : 0;
      }
    };
  }
  _idMap(src) {
    const v = findVar(src, "ID");
    const map = new Map();
    if (!v) return map;
    const idx = src.data.intComponents[v.intStart];
    const tags = src.data.intComponents[v.intStart + 1];
    for (let i = 0; i < src.data.count; i++) map.set(idx[i], { index: i, tag: tags[i] });
    return map;
  }
  gpu(abiDI, bind) {
    const src = this.source();
    // UE5.0 reads GPU emitters only; a CPU source (or none) gets InstanceCountOffset = -1 -> 0 particles.
    const gs = src && src.gpu !== false ? src.gpuState ?? null : null;
    const idVar = src ? findVar(src, "ID") : null;
    const tagReg = idVar && idVar.numInt >= 2 ? idVar.intStart + 1 : -1;
    const names = abiDI.arrays?.AttributeNames ?? [];
    const attrIndex = (nm) => {
      if (!src || !nm || nm === "None") return -1;
      const v = findVar(src, nm);
      if (!v) return -1;
      return v.numFloat > 0 ? v.floatStart : v.numInt > 0 ? v.intStart : -1;
    };
    eachBound(abiDI, {
      NumSpawnedParticles: (f) => bind.setConst(f, new Int32Array([gs?.numSpawned ?? 0])),
      SpawnedParticlesAcquireTag: (f) => bind.setConst(f, new Int32Array([gs?.acquireTag ?? 0])),
      InstanceCountOffset: (f) => bind.setConst(f, new Int32Array([gs ? gs.instanceCountOffset : -1])),
      SpawnedIDsBuffer: (f) => bind.setResource(f, gs?.spawnedIDsRes ?? EMPTY.sint),
      IDToIndexTable: (f) => bind.setResource(f, gs?.idToIndexRes ?? EMPTY.sint),
      InputFloatBuffer: (f) => bind.setResource(f, gs?.floatRes ?? EMPTY.float),
      InputIntBuffer: (f) => bind.setResource(f, gs?.intRes ?? EMPTY.sint),
      InputHalfBuffer: (f) => bind.setResource(f, EMPTY.half),
      ParticleStrideFloat: (f) => bind.setConst(f, new Int32Array([gs?.strideFloat ?? 0])),
      // ABI naming: the bound "ParticleStrideHalf" (paired with InputIntBuffer in all 62 shaders, multiplies int
      // component indices) is the int stride; half buffers are never bound, so both get the int stride.
      ParticleStrideInt: (f) => bind.setConst(f, new Int32Array([gs?.strideInt ?? 0])),
      ParticleStrideHalf: (f) => bind.setConst(f, new Int32Array([gs?.strideInt ?? 0])),
      // ABI naming: the bound 4-byte "AttributeCompressed" (paired with IDToIndexTable) is the acquire-tag register.
      AcquireTagRegisterIndex: (f) => bind.setConst(f, new Int32Array([tagReg])),
      AttributeCompressed: (f) => bind.setConst(f, f.size <= 4 ? new Int32Array([tagReg]) : new Int32Array(f.size / 4)),
      AttributeIndices: (f) => {
        const a = new Int32Array(Math.max(1, f.size / 4)).fill(-1);
        names.forEach((nm, i) => i < a.length && (a[i] = attrIndex(nm)));
        bind.setConst(f, a);
      },
      SystemLWCTile: (f) => bind.setConst(f, new Float32Array(3)),
    }, bind);
  }
}

// ============================================================================================================
//  Camera
// ============================================================================================================
export class CameraDI {
  static create(def, scope) {
    return new CameraDI(def, scope);
  }
  constructor() {
    this.pos = [0, 0, 0];
    this.fwd = [1, 0, 0];
    this.up = [0, 0, 1];
    this.right = [0, 1, 0];
  }
  tick(frame) {
    const c = frame?.camera;
    if (!c) return;
    // UE caches the player camera in the per-instance tick (FCameraDataInterface_InstanceData).
    this.pos = (c.positionUE ?? [0, 0, 0]).map(fr);
    this.fwd = (c.forwardUE ?? [1, 0, 0]).map(fr);
    this.up = (c.upUE ?? [0, 0, 1]).map(fr);
    const [ux, uy, uz] = this.up;
    const [fx, fy, fz] = this.fwd;
    // Right = Rotation.RotateVector(+Y) = Up x Forward (numeric cross, UE left-handed axes).
    this.right = [fr(uy * fz - uz * fy), fr(uz * fx - ux * fz), fr(ux * fy - uy * fx)];
    this.fov = c.fovDeg;
  }
  cpu(fnInfo) {
    if (fnInfo.name === "GetCameraPropertiesCPU/GPU") {
      // outputs: Camera Position World, View Forward Vector, View Up Vector, View Right Vector
      return (call) => {
        const v = [...this.pos, ...this.fwd, ...this.up, ...this.right];
        for (let i = 0; i < call.n; i++) for (let c = 0; c < 12; c++) call.outF[c][i] = v[c];
      };
    }
    if (fnInfo.name === "GetFieldOfView") {
      return (call) => {
        for (let i = 0; i < call.n; i++) call.outF[0][i] = this.fov ?? 90;
      };
    }
    return null;
  }
  gpu(abiDI, bind) {
    eachBound(abiDI, { SystemLWCTile: (f) => bind.setConst(f, new Float32Array(3)) }, bind);
  }
}

// ============================================================================================================
//  EmitterProperties, DebugDraw, MeshRendererInfo, Spline, FastPathLibrary
// ============================================================================================================
export class EmitterPropertiesDI {
  static create(def, scope) {
    return new EmitterPropertiesDI(def, scope);
  }
  constructor(def, scope) {
    const b = def?.props?.EmitterBinding ?? {};
    this.self = !b.BindingMode || String(b.BindingMode).endsWith("Self");
    this.other = b.EmitterName ?? null;
    this.scope = scope;
  }
  target() {
    const s = this.scope;
    if (this.self) return s.emitter ?? null;
    return s.emitter?.findEmitter?.(this.other) ?? s.system?.emitters?.find((e) => e.name === this.other) ?? null;
  }
  cpu(fnInfo) {
    if (fnInfo.name === "SetFixedBounds") {
      // inputs: Emitter, Execute, Enabled, Min (3), Max (3) [INFERENCE: input 2's meaning; 9 inputs, the first 3 constant]
      return (call) => {
        const e = this.target();
        if (!e) return;
        for (let i = 0; i < call.n; i++) {
          if (call.inI[1][i] === 0) continue;
          e.fixedBoundsOverride = call.inI[2][i] !== 0
            ? { min: [call.inF[3][i], call.inF[4][i], call.inF[5][i]], max: [call.inF[6][i], call.inF[7][i], call.inF[8][i]] }
            : null;
        }
      };
    }
    if (fnInfo.name === "GetLocalSpace") {
      return (call) => {
        const ls = this.target()?.localSpace ? -1 : 0;
        for (let i = 0; i < call.n; i++) call.outI[0][i] = ls;
      };
    }
    return null;
  }
}

/** Debug drawing is an editor/development feature: every function is a no-op (no outputs). */
export class DebugDrawDI {
  static create() {
    return new DebugDrawDI();
  }
  cpu(fnInfo) {
    return (call) => {
      for (let j = 0; j < (fnInfo.outputs ?? 0); j++) call.outI[j]?.fill(0, 0, call.n);
    };
  }
  gpu() {}
}

export class MeshRendererInfoDI {
  static create(def, scope) {
    return new MeshRendererInfoDI(def, scope);
  }
  constructor(def, scope) {
    const ex = def?.props?.MeshRenderer?.export;
    let renderer = null;
    for (const e of scope?.system?.emitters ?? []) for (const r of e.renderers ?? []) if (r && ex != null && r.export === ex) renderer = r;
    const lib = libOf(scope);
    // UE5.0: per mesh FBox(Mesh->GetBounds()) scaled by the renderer's mesh Scale [INFERENCE: scale applied].
    this.meshes = (renderer?.meshes ?? []).map((m) => {
      const b = m?.Mesh?.path ? lib?.meshBounds(m.Mesh.path) : null;
      const s = [num(m?.Scale?.X ?? 1), num(m?.Scale?.Y ?? 1), num(m?.Scale?.Z ?? 1)];
      return b ? { min: b.min.map((v, i) => fr(v * s[i])), max: b.max.map((v, i) => fr(v * s[i])) } : { min: [0, 0, 0], max: [0, 0, 0] };
    });
    this.buffer = new Float32Array(Math.max(1, this.meshes.length * 6));
    this.meshes.forEach((m, i) => this.buffer.set([...m.min, ...m.max], i * 6));
  }
  cpu(fnInfo) {
    if (fnInfo.name === "GetNumMeshes") {
      return (call) => {
        for (let i = 0; i < call.n; i++) call.outI[0][i] = this.meshes.length;
      };
    }
    if (fnInfo.name === "GetMeshLocalBounds") {
      return (call) => {
        for (let i = 0; i < call.n; i++) {
          const m = this.meshes[call.inI[fnInfo.inputs - 1][i]];
          for (let c = 0; c < 3; c++) {
            call.outF[c][i] = m ? m.min[c] : 0;
            call.outF[3 + c][i] = m ? m.max[c] : 0;
          }
        }
      };
    }
    return null;
  }
  gpu(abiDI, bind) {
    eachBound(abiDI, {
      NumMeshes: (f) => bind.setConst(f, new Uint32Array([this.meshes.length])),
      MeshDataBuffer: (f) => bind.setResource(f, { kind: "buffer", format: "float", components: 1, data: this.buffer, count: this.meshes.length * 6 }),
    }, bind);
  }
}

/**
 * Spline (User DI only, never called in the census). UE5.0 with no spline component: positions / directions are the
 * zero vector, transforms identity. A spline supplied by the integrator through
 * `scope.world.spline(def) -> { sample(fnName, u) -> number[] }` takes over.
 */
export class SplineDI {
  static create(def, scope) {
    return new SplineDI(def, scope);
  }
  constructor(def, scope) {
    this.spline = scope?.world?.spline?.(def) ?? null;
  }
  cpu(fnInfo) {
    const outs = fnInfo.outputs ?? 0;
    return (call) => {
      for (let i = 0; i < call.n; i++) {
        const v = this.spline ? this.spline.sample(fnInfo.name, call.inF[fnInfo.inputs - 1]?.[i] ?? 0) : null;
        for (let c = 0; c < outs; c++) call.outF[c][i] = v ? v[c] ?? 0 : 0;
      }
    };
  }
}

/** FQuat(const FMatrix&) (UE5.0 Quat.h), the body of the fast-path FastMatrixToQuaternion. m = 16 floats row-major. */
export function matrixToQuat(m, out = [0, 0, 0, 1]) {
  const M = (r, c) => m[r * 4 + c];
  const nz = (a, b, c) => Math.abs(a) <= 1e-4 && Math.abs(b) <= 1e-4 && Math.abs(c) <= 1e-4;
  if (nz(M(0, 0), M(0, 1), M(0, 2)) || nz(M(1, 0), M(1, 1), M(1, 2)) || nz(M(2, 0), M(2, 1), M(2, 2))) {
    out[0] = out[1] = out[2] = 0;
    out[3] = 1;
    return out;
  }
  const tr = fr(fr(M(0, 0) + M(1, 1)) + M(2, 2));
  if (tr > 0) {
    const invS = fr(1 / Math.sqrt(fr(tr + 1)));
    out[3] = fr(0.5 * fr(1 / invS));
    const s = fr(0.5 * invS);
    out[0] = fr(fr(M(1, 2) - M(2, 1)) * s);
    out[1] = fr(fr(M(2, 0) - M(0, 2)) * s);
    out[2] = fr(fr(M(0, 1) - M(1, 0)) * s);
  } else {
    let i = 0;
    if (M(1, 1) > M(0, 0)) i = 1;
    if (M(2, 2) > M(i, i)) i = 2;
    const nxt = [1, 2, 0];
    const j = nxt[i];
    const k = nxt[j];
    let s = fr(fr(fr(M(i, i) - M(j, j)) - M(k, k)) + 1);
    const invS = fr(1 / Math.sqrt(s));
    const qt = [0, 0, 0, 0];
    qt[i] = fr(0.5 * fr(1 / invS));
    s = fr(0.5 * invS);
    qt[3] = fr(fr(M(j, k) - M(k, j)) * s);
    qt[j] = fr(fr(M(i, j) + M(j, i)) * s);
    qt[k] = fr(fr(M(i, k) + M(k, i)) * s);
    out[0] = qt[0];
    out[1] = qt[1];
    out[2] = qt[2];
    out[3] = qt[3];
  }
  return out;
}

export class FastPathLibrary {
  static create() {
    return new FastPathLibrary();
  }
  cpu(fnInfo) {
    if (fnInfo.name !== "FastMatrixToQuaternion") return null;
    const m = new Float32Array(16);
    const q = [0, 0, 0, 1];
    return (call) => {
      for (let i = 0; i < call.n; i++) {
        for (let c = 0; c < 16; c++) m[c] = call.inF[c][i];
        matrixToQuat(m, q);
        for (let c = 0; c < 4; c++) call.outF[c][i] = q[c];
      }
    };
  }
}

// ============================================================================================================
export const DataDataInterfaces = {
  NiagaraDataInterfaceCurve: CurveDI,
  NiagaraDataInterfaceVector2DCurve: CurveDI,
  NiagaraDataInterfaceVectorCurve: CurveDI,
  NiagaraDataInterfaceVector4Curve: CurveDI,
  NiagaraDataInterfaceColorCurve: CurveDI,
  NiagaraDataInterfaceVectorField: VectorFieldDI,
  NiagaraDataInterfaceTexture: TextureDI,
  ...Object.fromEntries(Object.keys(ARRAY_TYPES).map((k) => [k, ArrayDI])),
  NiagaraDataInterfaceParticleRead: ParticleReadDI,
  NiagaraDataInterfaceCamera: CameraDI,
  NiagaraDataInterfaceEmitterProperties: EmitterPropertiesDI,
  NiagaraDataInterfaceDebugDraw: DebugDrawDI,
  NiagaraDataInterfaceMeshRendererInfo: MeshRendererInfoDI,
  NiagaraDataInterfaceSpline: SplineDI,
  FastPathLibrary,
  ...GridDataInterfaces,
};
