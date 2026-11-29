/**
 * NiagaraParams.js — engine parameter structs, value plumbing and constant tables of the Niagara emulator.
 *
 * One canonical byte representation per struct (little-endian 32-bit words, exactly the UE layout) is used three ways:
 *   1. copied into the system-script instance data sets through the cooked Spawn/UpdateInstance*Binding tables,
 *   2. bound as GPU constant buffers (FNiagaraGlobalParameters / System / Owner / Emitter / External + PREV_ copies),
 *   3. prefixed into CPU particle-script VM constant tables.
 *
 * Engine structs (B1 = UE 5.0 Niagara; offsets proven by the cooked binding tables, the GPU ABI cbuffer members and the
 * CPU bytecode constant reads, see tests/test-niagara-core-layout.mjs):
 *   FNiagaraGlobalParameters  32 B: 0 EngineDeltaTime f, 4 EngineInvDeltaTime f, 8 EngineTime f, 12 EngineRealTime f,
 *                                   16 QualityLevel i, 20..31 pad
 *   FNiagaraSystemParameters  48 B: 0 TimeSinceRendered f, 4 LODDistance f, 8 LODDistanceFraction f, 12 SystemAge f,
 *                                   16 ExecutionState i (= Engine.Owner.ExecutionState, the requested state), 20 TickCount i,
 *                                   24 NumEmitters i, 28 NumEmittersAlive i, 32 SignificanceIndex i, 36 RandomSeed i, pad
 *   FNiagaraOwnerParameters  512 B: 0 LocalToWorld, 64 WorldToLocal, 128 LocalToWorldTransposed, 192 WorldToLocalTransposed,
 *                                   256 LocalToWorldNoScale, 320 WorldToLocalNoScale (float4x4, UE row-vector convention,
 *                                   component j = M[j>>2][j&3]), 384 Rotation (quat xyzw), 400 Position, 416 Velocity,
 *                                   432 XAxis, 448 YAxis, 464 ZAxis, 480 Scale, 496 LWCTile (float4 each, xyz used)
 *   FNiagaraEmitterParameters 32 B: 0 NumParticles i, 4 TotalSpawnedParticles i, 8 SpawnCountScale f, 12 Age f,
 *                                   16 RandomSeed i, 20 InstanceSeed i, pad
 *
 * VM constant tables (byte offsets used by the bytecode's constant operands):
 *   system scripts            [Global 32][External E][Literals]                                   literals at 32 + E
 *   CPU particle scripts      [Global][System][Owner][Emitter][External E][Literals]              literals at 624 + E
 *   ParticleSpawnScriptInterpolated
 *                             [Global][System][Owner][Emitter][External E]
 *                             [PREV Global][PREV System][PREV Owner][PREV Emitter][PREV External E][Literals]
 *                                                                                                 literals at 2·(624 + E)
 *   E = executionParamStore.parameterSize (unpadded). The interpolated store holds 2·E bytes: current params at
 *   [0, E), their PREV_ copies at [E, 2E) (cooked offsets). Update / event scripts of interpolated emitters use the
 *   non-interpolated layout. Matches UE's FNiagaraScriptExecutionContext::BuildConstantBufferTable order.
 */

export const ExecState = Object.freeze({ Active: 0, Inactive: 1, InactiveClear: 2, Complete: 3, Disabled: 4 });
export const EXEC_STATE_NAMES = ["Active", "Inactive", "InactiveClear", "Complete", "Disabled"];

export const GLOBAL_SIZE = 32, SYSTEM_SIZE = 48, OWNER_SIZE = 512, EMITTER_SIZE = 32;
/** Engine prefix of CPU particle-script constant tables (Global + System + Owner + Emitter). */
export const ENGINE_PREFIX = GLOBAL_SIZE + SYSTEM_SIZE + OWNER_SIZE + EMITTER_SIZE; // 624
export const STRUCT_BASE = Object.freeze({ Global: 0, System: 32, Owner: 80, Emitter: 592 });

/** field name -> [byte offset, kind 'f'|'i', components] */
export const STRUCT_FIELDS = Object.freeze({
  Global: {
    EngineDeltaTime: [0, "f", 1], EngineInvDeltaTime: [4, "f", 1], EngineTime: [8, "f", 1], EngineRealTime: [12, "f", 1],
    QualityLevel: [16, "i", 1], _Pad0: [20, "i", 1], _Pad1: [24, "i", 1], _Pad2: [28, "i", 1],
  },
  System: {
    TimeSinceRendered: [0, "f", 1], LODDistance: [4, "f", 1], LODDistanceFraction: [8, "f", 1], SystemAge: [12, "f", 1],
    ExecutionState: [16, "i", 1], TickCount: [20, "i", 1], NumEmitters: [24, "i", 1], NumEmittersAlive: [28, "i", 1],
    SignificanceIndex: [32, "i", 1], RandomSeed: [36, "i", 1], _Pad0: [40, "i", 1], _Pad1: [44, "i", 1],
  },
  Owner: {
    LocalToWorld: [0, "f", 16], WorldToLocal: [64, "f", 16], LocalToWorldTransposed: [128, "f", 16],
    WorldToLocalTransposed: [192, "f", 16], LocalToWorldNoScale: [256, "f", 16], WorldToLocalNoScale: [320, "f", 16],
    Rotation: [384, "f", 4], Position: [400, "f", 4], Velocity: [416, "f", 4], XAxis: [432, "f", 4], YAxis: [448, "f", 4],
    ZAxis: [464, "f", 4], Scale: [480, "f", 4], LWCTile: [496, "f", 4],
  },
  Emitter: {
    NumParticles: [0, "i", 1], TotalSpawnedParticles: [4, "i", 1], SpawnCountScale: [8, "f", 1], Age: [12, "f", 1],
    RandomSeed: [16, "i", 1], InstanceSeed: [20, "i", 1], _Pad0: [24, "i", 1], _Pad1: [28, "i", 1],
  },
});

/** Classify a byte offset of the particle-script engine prefix: {struct, field, prev, kind} or null (External/literal). */
export function classifyEngineOffset(off, externalSize = 0, interp = false) {
  let prev = false;
  if (interp && off >= ENGINE_PREFIX + externalSize) {
    off -= ENGINE_PREFIX + externalSize;
    prev = true;
  }
  if (off < 0 || off >= ENGINE_PREFIX) return null;
  for (const s of ["Emitter", "Owner", "System", "Global"]) {
    if (off >= STRUCT_BASE[s]) {
      const r = off - STRUCT_BASE[s];
      for (const [name, [o, kind, n]] of Object.entries(STRUCT_FIELDS[s])) {
        if (r >= o && r < o + 4 * n) return { struct: s, field: name, component: (r - o) >> 2, prev, kind };
      }
      return { struct: s, field: null, prev, kind: null };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Bytes / types

export function b64ToBytes(s) {
  if (!s) return new Uint8Array(0);
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(s, "base64"));
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const F = "f", I = "i";
const TYPE_WORDS = {
  NiagaraFloat: [F], Float: [F], NiagaraInt32: [I], Int32: [I], NiagaraBool: [I], Bool: [I],
  Vector2f: [F, F], Vector2D: [F, F], Vector3f: [F, F, F], Vector: [F, F, F], NiagaraPosition: [F, F, F],
  Vector4f: [F, F, F, F], Vector4: [F, F, F, F], LinearColor: [F, F, F, F], Quat4f: [F, F, F, F], Quat: [F, F, F, F],
  Matrix44f: new Array(16).fill(F), NiagaraMatrix: new Array(16).fill(F), Matrix: new Array(16).fill(F),
  NiagaraID: [I, I], NiagaraSpawnInfo: [I, F, F, I], MeshTriCoordinate: [I, F, F, F], NiagaraHalf: [F],
};
/** Word kinds ('f'|'i') of a Niagara type name, in struct byte order. Enums are int32. null = not a value type. */
export function typeWords(type) {
  if (type && typeof type === "object") type = type.type;
  if (!type) return null;
  if (type.startsWith("Enum:")) return [I];
  if (type.startsWith("Class:")) return null;
  return TYPE_WORDS[type] || null;
}

/**
 * Variable layout of a cooked data set variable: {name, type, size, floats:[[component, byteOffset]], ints:[...], halfs:[...]}.
 * Uses the cooked per-component byte offsets when present, else the type table.
 */
export function variableLayout(v) {
  const L = v.layout || v.LayoutInfo || null;
  const fs = v.floatStart ?? v.FloatComponentStart ?? 0, is = v.intStart ?? v.Int32ComponentStart ?? 0, hs = v.halfStart ?? v.HalfComponentStart ?? 0;
  let floats, ints, halfs;
  if (L && (L.FloatComponentByteOffsets || L.Int32ComponentByteOffsets)) {
    floats = (L.FloatComponentByteOffsets || []).map((b, j) => [fs + j, b]);
    ints = (L.Int32ComponentByteOffsets || []).map((b, j) => [is + j, b]);
    halfs = (L.HalfComponentByteOffsets || []).map((b, j) => [hs + j, b]);
  } else {
    const w = typeWords(v.type || v.TypeDef) || [];
    floats = []; ints = []; halfs = [];
    w.forEach((k, j) => (k === F ? floats : ints).push([(k === F ? fs + floats.length : is + ints.length), 4 * j]));
  }
  let size = 0;
  for (const [, b] of floats) size = Math.max(size, b + 4);
  for (const [, b] of ints) size = Math.max(size, b + 4);
  for (const [, b] of halfs) size = Math.max(size, b + 2);
  return { name: v.name ?? v.Name, type: v.type ?? v.TypeDef, size, floats, ints, halfs };
}

/** Build {variables: Map name -> layout, numFloat, numInt, numHalf} for a cooked data set ({variables, total*}). */
export function dataSetInfo(ds) {
  const variables = new Map();
  for (const v of ds.variables || []) variables.set(v.name, variableLayout(v));
  return {
    variables,
    numFloat: ds.totalFloatComponents ?? 0,
    numInt: ds.totalInt32Components ?? 0,
    numHalf: ds.totalHalfComponents ?? 0,
  };
}

/**
 * Data set info for an event payload (EventGenerators[].DataSetCompiledData or a WriteDataSets entry). When the cooked
 * VariableLayouts are missing, components are assigned in variable order (floats / ints separately).
 */
export function eventDataSetInfo(cd) {
  const vars = cd.Variables || cd.variables || [];
  const lays = cd.VariableLayouts || [];
  const variables = new Map();
  let nf = 0, ni = 0;
  vars.forEach((v, k) => {
    const L = lays[k];
    const lay = L ? variableLayout({ name: v.Name, type: v.TypeDef, layout: L.LayoutInfo, floatStart: L.FloatComponentStart, intStart: L.Int32ComponentStart, halfStart: L.HalfComponentStart })
      : variableLayout({ name: v.Name, type: v.TypeDef, floatStart: nf, intStart: ni });
    for (const [c] of lay.floats) nf = Math.max(nf, c + 1);
    for (const [c] of lay.ints) ni = Math.max(ni, c + 1);
    variables.set(v.Name, lay);
  });
  return { variables, numFloat: cd.TotalFloatComponents ?? nf, numInt: cd.TotalInt32Components ?? ni, numHalf: cd.TotalHalfComponents ?? 0 };
}

// ---------------------------------------------------------------------------------------------------------------------
// Blocks (one struct instance as bytes)
/** Half bits (Uint16Array) -> Float32Array of the first n values. */
export function halfToFloatArray(h, n) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = h[i], s = x & 0x8000 ? -1 : 1, e = (x >> 10) & 31, m = x & 1023;
    out[i] = e === 0 ? s * m * 5.960464477539063e-8 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
  }
  return out;
}


export class Block {
  constructor(size) {
    this.u8 = new Uint8Array((size + 15) & ~15);
    this.f32 = new Float32Array(this.u8.buffer);
    this.i32 = new Int32Array(this.u8.buffer);
    this.u32 = new Uint32Array(this.u8.buffer);
    this.size = size;
  }
  copyFrom(b) { this.u8.set(b.u8); }
  setF(off, v) { this.f32[off >> 2] = v; }
  setI(off, v) { this.i32[off >> 2] = v; }
  getF(off) { return this.f32[off >> 2]; }
  getI(off) { return this.i32[off >> 2]; }
}

/** A struct with its PREV_ copy (previous tick). */
export class DualBlock {
  constructor(size) {
    this.cur = new Block(size);
    this.prev = new Block(size);
  }
  /** start of tick: previous = current */
  rotate() { this.prev.copyFrom(this.cur); }
  set(field, value, table) {
    const [o, k, n] = table[field];
    const B = this.cur;
    if (n === 1) (k === "f" ? B.f32 : B.i32)[o >> 2] = value;
    else for (let j = 0; j < n; j++) (k === "f" ? B.f32 : B.i32)[(o >> 2) + j] = value[j] ?? 0;
  }
  get(field, table, prev = false) {
    const [o, k, n] = table[field];
    const B = prev ? this.prev : this.cur;
    const a = k === "f" ? B.f32 : B.i32;
    return n === 1 ? a[o >> 2] : Array.from(a.subarray(o >> 2, (o >> 2) + n));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// UE math (row-vector convention: v' = v · M, M[3] = translation; FMatrix44f memory = rows)

/** UE FTransform::ToMatrixWithScale: rotation quat [x,y,z,w], scale [sx,sy,sz], translation [x,y,z] -> Float64Array(16). */
export function composeUE(pos, q, s = [1, 1, 1], out = new Float64Array(16)) {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  out[0] = (1 - (yy + zz)) * s[0]; out[1] = (xy + wz) * s[0]; out[2] = (xz - wy) * s[0]; out[3] = 0;
  out[4] = (xy - wz) * s[1]; out[5] = (1 - (xx + zz)) * s[1]; out[6] = (yz + wx) * s[1]; out[7] = 0;
  out[8] = (xz + wy) * s[2]; out[9] = (yz - wx) * s[2]; out[10] = (1 - (xx + yy)) * s[2]; out[11] = 0;
  out[12] = pos[0]; out[13] = pos[1]; out[14] = pos[2]; out[15] = 1;
  return out;
}

/** Decompose a UE row-vector matrix into {position, rotation (quat xyzw), scale}. */
export function decomposeUE(m) {
  const sx = Math.hypot(m[0], m[1], m[2]), sy0 = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]);
  // handedness: negative determinant -> flip one axis (UE flips X)
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);
  const sxs = det < 0 ? -sx : sx;
  const r = [m[0] / (sxs || 1), m[1] / (sxs || 1), m[2] / (sxs || 1), m[4] / (sy0 || 1), m[5] / (sy0 || 1), m[6] / (sy0 || 1), m[8] / (sz || 1), m[9] / (sz || 1), m[10] / (sz || 1)];
  // rotation matrix rows r0..r2 (row-vector convention) -> quat (UE FQuat(FMatrix))
  const t = r[0] + r[4] + r[8];
  let x, y, z, w;
  if (t > 0) {
    const s = 0.5 / Math.sqrt(t + 1);
    w = 0.25 / s; x = (r[5] - r[7]) * s; y = (r[6] - r[2]) * s; z = (r[1] - r[3]) * s;
  } else if (r[0] > r[4] && r[0] > r[8]) {
    const s = 2 * Math.sqrt(1 + r[0] - r[4] - r[8]);
    w = (r[5] - r[7]) / s; x = 0.25 * s; y = (r[3] + r[1]) / s; z = (r[6] + r[2]) / s;
  } else if (r[4] > r[8]) {
    const s = 2 * Math.sqrt(1 + r[4] - r[0] - r[8]);
    w = (r[6] - r[2]) / s; x = (r[3] + r[1]) / s; y = 0.25 * s; z = (r[7] + r[5]) / s;
  } else {
    const s = 2 * Math.sqrt(1 + r[8] - r[0] - r[4]);
    w = (r[1] - r[3]) / s; x = (r[6] + r[2]) / s; y = (r[7] + r[5]) / s; z = 0.25 * s;
  }
  return { position: [m[12], m[13], m[14]], rotation: [x, y, z, w], scale: [sxs, sy0, sz] };
}

export function invert4(m, out = new Float64Array(16)) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3], a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11], a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) { out.fill(0); return out; }
  det = 1 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det; out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det; out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det; out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det; out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det; out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det; out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det; out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det; out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

/** a · b (row-vector convention: apply a then b). */
export function mul4(a, b, out = new Float64Array(16)) {
  for (let r = 0; r < 4; r++) {
    const a0 = a[r * 4], a1 = a[r * 4 + 1], a2 = a[r * 4 + 2], a3 = a[r * 4 + 3];
    for (let c = 0; c < 4; c++) out[r * 4 + c] = a0 * b[c] + a1 * b[4 + c] + a2 * b[8 + c] + a3 * b[12 + c];
  }
  return out;
}

function putMat(f32, word, m, transpose = false) {
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) f32[word + r * 4 + c] = transpose ? m[c * 4 + r] : m[r * 4 + c];
}

/**
 * Fill FNiagaraOwnerParameters from a UE local-to-world matrix (row-vector, cm) and a velocity (cm/s).
 * NoScale matrices drop the scale (rotation + translation only).
 */
export function fillOwner(block, localToWorld, velocity = [0, 0, 0]) {
  const f = block.f32;
  const d = decomposeUE(localToWorld);
  const inv = invert4(localToWorld);
  const ns = composeUE(d.position, d.rotation, [1, 1, 1]);
  const nsInv = invert4(ns);
  putMat(f, 0, localToWorld); putMat(f, 16, inv); putMat(f, 32, localToWorld, true); putMat(f, 48, inv, true);
  putMat(f, 64, ns); putMat(f, 80, nsInv);
  f[96] = d.rotation[0]; f[97] = d.rotation[1]; f[98] = d.rotation[2]; f[99] = d.rotation[3];
  f[100] = d.position[0]; f[101] = d.position[1]; f[102] = d.position[2]; f[103] = 0;
  f[104] = velocity[0]; f[105] = velocity[1]; f[106] = velocity[2]; f[107] = 0;
  f[108] = ns[0]; f[109] = ns[1]; f[110] = ns[2]; f[111] = 0;
  f[112] = ns[4]; f[113] = ns[5]; f[114] = ns[6]; f[115] = 0;
  f[116] = ns[8]; f[117] = ns[9]; f[118] = ns[10]; f[119] = 0;
  f[120] = d.scale[0]; f[121] = d.scale[1]; f[122] = d.scale[2]; f[123] = 0;
  f[124] = 0; f[125] = 0; f[126] = 0; f[127] = 0;
  return d;
}

// ---------------------------------------------------------------------------------------------------------------------
// Engine parameters of one system instance

export class EngineParams {
  constructor(numEmitters) {
    this.global = new DualBlock(GLOBAL_SIZE);
    this.system = new DualBlock(SYSTEM_SIZE);
    this.owner = new DualBlock(OWNER_SIZE);
    this.emitters = Array.from({ length: numEmitters }, () => new DualBlock(EMITTER_SIZE));
    this.owner.cur.f32[0] = this.owner.cur.f32[5] = this.owner.cur.f32[10] = this.owner.cur.f32[15] = 1;
  }
  rotate() {
    this.global.rotate(); this.system.rotate(); this.owner.rotate();
    for (const e of this.emitters) e.rotate();
  }
  setGlobal(dt, time, qualityLevel = 3, realTime = time) {
    const g = this.global.cur;
    g.f32[0] = dt; g.f32[1] = dt > 0 ? 1 / dt : 0; g.f32[2] = time; g.f32[3] = realTime; g.i32[4] = qualityLevel;
  }
  /** Copy everything from cur to prev (first tick: PREV = current). */
  syncPrev() {
    this.global.prev.copyFrom(this.global.cur); this.system.prev.copyFrom(this.system.cur); this.owner.prev.copyFrom(this.owner.cur);
    for (const e of this.emitters) e.prev.copyFrom(e.cur);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// External parameter stores (script ScriptExecutionParamStore / GPU External cbuffer)

/**
 * Named parameter block. entries: [{name, type, offset, size}] (byte offsets in `bytes`); PREV_<X> entries are
 * linked to <X> and refreshed from its previous value by update().
 *   resolve(name, dv, offset, size, entry) -> boolean   writes the current value of `name` (false = keep default)
 */
export class ExternalParams {
  constructor(entries, defaults, size) {
    this.size = size;
    this.bytes = new Uint8Array((Math.max(size, defaults ? defaults.length : 0) + 15) & ~15);
    if (defaults) this.bytes.set(defaults.subarray(0, this.bytes.length));
    this.dv = new DataView(this.bytes.buffer);
    this.u32 = new Uint32Array(this.bytes.buffer);
    const byName = new Map();
    for (const e of entries) byName.set(e.name, e);
    this.current = entries.filter((e) => !e.name.startsWith("PREV_"));
    this.prevPairs = [];
    for (const e of entries) {
      if (!e.name.startsWith("PREV_")) continue;
      const cur = byName.get(e.name.slice(5));
      if (cur) this.prevPairs.push([e.offset, cur.offset, Math.min(e.size, cur.size)]);
    }
    this.byName = byName;
    this.first = true;
  }
  /** Refresh: PREV_ copies take the values of the previous update, then current values are resolved. */
  update(resolve) {
    const b = this.bytes;
    if (!this.first) for (const [p, c, n] of this.prevPairs) b.copyWithin(p, c, c + n);
    for (const e of this.current) resolve(e.name, this.dv, e.offset, e.size, e);
    if (this.first) {
      for (const [p, c, n] of this.prevPairs) b.copyWithin(p, c, c + n);
      this.first = false;
    }
  }
  /** Write a value (number | number[] | typed array of words) to a named parameter. */
  set(name, value, kinds) {
    const e = this.byName.get(name);
    if (!e) return false;
    writeValue(this.dv, e.offset, e.size, value, kinds || typeWords(e.type));
    return true;
  }
  get(name) {
    const e = this.byName.get(name);
    if (!e) return undefined;
    return readValue(this.dv, e.offset, e.size, typeWords(e.type), e.type);
  }
}

/** Build ExternalParams for a cooked script executionParamStore (CPU layout: cooked offsets, value params only). */
export function cpuExternalParams(eps, interp = false) {
  const size = eps?.parameterSize || 0;
  const defaults = b64ToBytes(eps?.data);
  const entries = (eps?.parameters || []).filter((p) => p.size != null && !String(p.type).startsWith("Class:"))
    .map((p) => ({ name: p.name, type: p.type, offset: p.offset, size: p.size }));
  return new ExternalParams(entries, defaults, interp ? size * 2 : size);
}

/**
 * Build ExternalParams for a GPU External cbuffer (abi index `external`: parameters with padded `offset`).
 * Defaults come from the script store bytes remapped through srcOffset -> offset.
 */
export function gpuExternalParams(external, storeData) {
  const size = external?.paddedParameterSize || 0;
  const entries = (external?.parameters || []).map((p) => ({ name: p.name, type: p.type, offset: p.offset, size: p.size, srcOffset: p.srcOffset }));
  const ep = new ExternalParams(entries, null, Math.max(size, ...entries.map((e) => e.offset + e.size), 0));
  const src = b64ToBytes(storeData);
  for (const e of entries) if (e.srcOffset + e.size <= src.length) ep.bytes.set(src.subarray(e.srcOffset, e.srcOffset + e.size), e.offset);
  let prevBase = Infinity;
  for (const e of entries) if (e.name.startsWith("PREV_")) prevBase = Math.min(prevBase, e.offset);
  ep.prevBase = Number.isFinite(prevBase) ? prevBase & ~15 : -1;
  return ep;
}

export function writeValue(dv, off, size, value, kinds) {
  const n = size >> 2;
  if (typeof value === "boolean") value = value ? -1 : 0;
  if (typeof value === "number") {
    if (kinds && kinds[0] === "i") dv.setInt32(off, value | 0, true);
    else dv.setFloat32(off, value, true);
    return;
  }
  if (value instanceof Int32Array || value instanceof Uint32Array) {
    for (let j = 0; j < Math.min(n, value.length); j++) dv.setInt32(off + 4 * j, value[j] | 0, true);
    return;
  }
  for (let j = 0; j < Math.min(n, value.length); j++) {
    const k = kinds ? kinds[j] : "f";
    if (k === "i") dv.setInt32(off + 4 * j, value[j] | 0, true);
    else dv.setFloat32(off + 4 * j, value[j], true);
  }
}

export function readValue(dv, off, size, kinds, type) {
  const n = size >> 2;
  const out = [];
  for (let j = 0; j < n; j++) out.push(kinds && kinds[j] === "i" ? dv.getInt32(off + 4 * j, true) : dv.getFloat32(off + 4 * j, true));
  if (type === "NiagaraBool") return out[0] !== 0;
  return n === 1 ? out[0] : out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Constant tables

function asU8(b) { return b instanceof Uint8Array ? b : new Uint8Array(b.buffer || b, b.byteOffset || 0, b.byteLength); }

/** VM constant table {u8, f32, i32, dv, literalStart} sized for `len` bytes. */
function newTable(len, literalStart) {
  const u8 = new Uint8Array((len + 3) & ~3);
  return { u8, f32: new Float32Array(u8.buffer), i32: new Int32Array(u8.buffer), dv: new DataView(u8.buffer), literalStart };
}

/** System script table [Global][External][Literals]. */
export class SystemConstantTable {
  constructor(script, external) {
    const lit = b64ToBytes(script.literals);
    this.external = external;
    this.extSize = external.size;
    this.literalStart = GLOBAL_SIZE + this.extSize;
    this.table = newTable(this.literalStart + lit.length, this.literalStart);
    this.table.u8.set(lit, this.literalStart);
  }
  refresh(engine) {
    const u = this.table.u8;
    u.set(engine.global.cur.u8.subarray(0, GLOBAL_SIZE), 0);
    u.set(this.external.bytes.subarray(0, this.extSize), GLOBAL_SIZE);
  }
}

/** CPU particle script table (see header). */
export class ParticleConstantTable {
  constructor(script, external, interp) {
    const lit = b64ToBytes(script.literals);
    this.external = external;
    this.interp = !!interp;
    this.extSize = interp ? external.size >> 1 : external.size;
    this.half = ENGINE_PREFIX + this.extSize;
    this.literalStart = this.interp ? 2 * this.half : this.half;
    this.table = newTable(this.literalStart + lit.length, this.literalStart);
    this.table.u8.set(lit, this.literalStart);
  }
  refresh(engine, emitterIndex) {
    const u = this.table.u8, E = this.extSize, em = engine.emitters[emitterIndex];
    u.set(engine.global.cur.u8.subarray(0, GLOBAL_SIZE), STRUCT_BASE.Global);
    u.set(engine.system.cur.u8.subarray(0, SYSTEM_SIZE), STRUCT_BASE.System);
    u.set(engine.owner.cur.u8.subarray(0, OWNER_SIZE), STRUCT_BASE.Owner);
    u.set(em.cur.u8.subarray(0, EMITTER_SIZE), STRUCT_BASE.Emitter);
    u.set(this.external.bytes.subarray(0, E), ENGINE_PREFIX);
    if (this.interp) {
      const b = this.half;
      u.set(engine.global.prev.u8.subarray(0, GLOBAL_SIZE), b + STRUCT_BASE.Global);
      u.set(engine.system.prev.u8.subarray(0, SYSTEM_SIZE), b + STRUCT_BASE.System);
      u.set(engine.owner.prev.u8.subarray(0, OWNER_SIZE), b + STRUCT_BASE.Owner);
      u.set(em.prev.u8.subarray(0, EMITTER_SIZE), b + STRUCT_BASE.Emitter);
      u.set(this.external.bytes.subarray(E, 2 * E), b + ENGINE_PREFIX);
    }
  }
  /** Only the External part (per spawn group). */
  refreshExternal() {
    const u = this.table.u8, E = this.extSize;
    u.set(this.external.bytes.subarray(0, E), ENGINE_PREFIX);
    if (this.interp) u.set(this.external.bytes.subarray(E, 2 * E), this.half + ENGINE_PREFIX);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// View uniform buffer (only the members census shaders read; names per the B1Shader ABI, [INFERENCE] for names)

export const VIEW_SIZE = 5232;
export const VIEW_FIELDS = Object.freeze({
  TranslatedWorldToClip: 0, RelativeWorldToClip: 64, TranslatedWorldToView: 192, ScreenToRelativeWorld: 768,
  ViewTilePosition: 960, MatrixTilePosition: 976, ViewForward: 992, ViewUp: 1008, InvDeviceZToWorldZTransform: 1072,
  ScreenPositionScaleBias: 1088, RelativeWorldCameraOrigin: 1104, WorldViewOrigin: 1136, RelativePreViewTranslation: 1152,
  ViewSizeAndInvSize: 2000,
});

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/**
 * Fill the View uniform buffer for a camera in UE space:
 *   camera = {positionUE [cm], forwardUE, upUE, fovDeg (vertical, three.js convention), aspect, near [cm], far, viewportSize [w,h]}
 * Matrices are UE row-vector, reversed-Z infinite perspective (FReversedZPerspectiveMatrix with far = inf), LWC tile 0.
 * Returns {viewToClip, worldToClip, ...} as Float64Array(16) for callers (e.g. depth reconstruction in DIs).
 */
export function fillViewBuffer(f32, camera) {
  f32.fill(0);
  const pos = camera.positionUE || [0, 0, 0];
  const fwd = norm(camera.forwardUE || [1, 0, 0]);
  let up = camera.upUE || [0, 0, 1];
  const right = norm(cross(up, fwd));
  up = cross(fwd, right);
  const near = camera.near || 10;
  const vfov = ((camera.fovDeg || 60) * Math.PI) / 180;
  const aspect = camera.aspect || 16 / 9;
  const [w, h] = camera.viewportSize || [1920, 1080];
  // translated world -> view: rows map world axes onto (right, up, forward)
  const tv = new Float64Array([right[0], up[0], fwd[0], 0, right[1], up[1], fwd[1], 0, right[2], up[2], fwd[2], 0, 0, 0, 0, 1]);
  const ty = 1 / Math.tan(vfov / 2), tx = ty / aspect;
  const proj = new Float64Array([tx, 0, 0, 0, 0, ty, 0, 0, 0, 0, 0, 1, 0, 0, near, 0]);
  const tw2c = mul4(tv, proj);
  const tr = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -pos[0], -pos[1], -pos[2], 1]);
  const w2c = mul4(tr, tw2c);
  // screen (x, y, deviceZ, 1) -> world: UE ScreenToWorld = [1 0 0 0; 0 1 0 0; 0 0 P22 1; 0 0 P32 0] · inv(ViewProj)
  const s2c = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, proj[10], 1, 0, 0, proj[14], 0]);
  const s2w = mul4(s2c, invert4(w2c));
  const put = (name, m) => putMat(f32, VIEW_FIELDS[name] >> 2, m);
  const put4 = (name, v) => { const o = VIEW_FIELDS[name] >> 2; for (let j = 0; j < v.length; j++) f32[o + j] = v[j]; };
  put("TranslatedWorldToClip", tw2c);
  put("RelativeWorldToClip", w2c);
  put("TranslatedWorldToView", tv);
  put("ScreenToRelativeWorld", s2w);
  put4("ViewForward", fwd);
  put4("ViewUp", up);
  // CreateInvDeviceZToWorldZTransform for a perspective projection: (0, 0, 1/DepthAdd, DepthMul/DepthAdd - 1e-8)
  put4("InvDeviceZToWorldZTransform", [0, 0, 1 / near, proj[10] / near - 1e-8]);
  put4("ScreenPositionScaleBias", [0.5, -0.5, 0.5, 0.5]);
  put4("RelativeWorldCameraOrigin", pos);
  put4("WorldViewOrigin", pos);
  put4("RelativePreViewTranslation", [-pos[0], -pos[1], -pos[2]]);
  put4("ViewSizeAndInvSize", [w, h, 1 / w, 1 / h]);
  return { viewToClip: proj, translatedWorldToView: tv, translatedWorldToClip: tw2c, worldToClip: w2c, screenToWorld: s2w };
}

// ---------------------------------------------------------------------------------------------------------------------
// Spawn info

/** GPU spawn-info packing (8 slots) per the dispatch protocol: offsets[k] = first spawn index of group k+1. */
export const MAX_GPU_SPAWN_INFOS = 8;
export function packGpuSpawnInfos(infos, offsetsI32, paramsWords) {
  // offsetsI32: Int32Array(8); paramsWords: Int32Array(32) aliasing a Float32Array (x IntervalDt, y InterpStartDt, z SpawnGroup bits, w start bits)
  const f = new Float32Array(paramsWords.buffer, paramsWords.byteOffset, paramsWords.length);
  const used = [];
  for (const s of infos) if (s.count > 0 && used.length < MAX_GPU_SPAWN_INFOS) used.push(s);
  let start = 0;
  const starts = [];
  for (const s of used) { starts.push(start); start += s.count; }
  const total = start;
  for (let k = 0; k < MAX_GPU_SPAWN_INFOS; k++) {
    offsetsI32[k] = k + 1 < used.length ? starts[k + 1] : 0x7fffffff;
    if (k < used.length) {
      f[4 * k] = used[k].intervalDt; f[4 * k + 1] = used[k].interpStartDt;
      paramsWords[4 * k + 2] = used[k].spawnGroup | 0; paramsWords[4 * k + 3] = starts[k];
    } else {
      f[4 * k] = -1; f[4 * k + 1] = 0; paramsWords[4 * k + 2] = 0; paramsWords[4 * k + 3] = total;
    }
  }
  return total;
}
