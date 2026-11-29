// Unit tests for packages/action-3d/niagara/di/DataDIs.js + DataGridDIs.js + DIDataLibrary.js.
//   node tests/test-niagara-di-data.mjs        (bun works too)
// Expected values are hand-computed from the UE 5.0 formulas quoted next to each check (float32 rounding included).
// Data-backed checks run when wukong-all's didata / raw exports exist (WUKONG_VFX2 overrides the location).
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, promises as fsp } from "node:fs";
import path from "node:path";
import { DataDataInterfaces, matrixToQuat } from "../packages/action-3d/niagara/di/DataDIs.js";
import { DIDataLibrary } from "../packages/action-3d/niagara/di/DIDataLibrary.js";
import { f16ToF32 } from "../packages/action-3d/niagara/DxbcToJs.js";

const f32 = Math.fround;
let passed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed++;
  } catch (e) {
    console.error("FAIL", name);
    throw e;
  }
};
const atest = async (name, fn) => {
  try {
    await fn();
    passed++;
  } catch (e) {
    console.error("FAIL", name);
    throw e;
  }
};

/** VectorVM external call: inputs = [{f:[...]} | {i:[...]} | null(userPtr)], outputs = count. */
function mkCall(n, inputs, nOut) {
  const reg = () => {
    const b = new ArrayBuffer(4 * Math.max(4, n));
    return [new Float32Array(b), new Int32Array(b)];
  };
  const inF = [];
  const inI = [];
  for (const x of inputs) {
    const [F, I] = reg();
    if (x?.f) F.set(x.f);
    if (x?.i) I.set(x.i);
    inF.push(F);
    inI.push(I);
  }
  const outF = [];
  const outI = [];
  for (let j = 0; j < nOut; j++) {
    const [F, I] = reg();
    outF.push(F);
    outI.push(I);
  }
  return { n, chunkStart: 0, startInstance: 0, inF, inI, inConst: inputs.map((x) => (x ? -1 : 0)), outF, outI };
}
const run = (inst, fnInfo, n, inputs) => {
  const fn = inst.cpu({ inputs: inputs.length, FunctionSpecifiers: [], ...fnInfo });
  assert.ok(fn, `cpu(${fnInfo.name}) returned null`);
  const call = mkCall(n, inputs, fnInfo.outputs);
  fn(call);
  return call;
};
const U = null; // user-pointer input (a constant; DIs ignore it)

/** Mock GPU bind: records constants / resources by field name. */
function mkBind(staticBase = 100) {
  const consts = {};
  const res = {};
  const unhandled = [];
  const statics = [];
  return {
    consts, res, unhandled, statics,
    setConst: (f, v) => (consts[f.name] = typeof v === "number" ? v : Array.from(v)),
    setResource: (f, r) => (res[f.name] = r),
    appendStaticFloat: (a) => {
      statics.push(a);
      return staticBase;
    },
    unhandled: (f) => unhandled.push(f.name),
  };
}
const fields = (...names) => names.map((n) => (typeof n === "string" ? { name: n, bound: true, size: 16 } : { bound: true, ...n }));
const scope0 = (extra = {}) => ({ system: { key: "/Game/T", emitters: [] }, emitter: null, script: null, world: {}, library: {}, ...extra });

// ---------------------------------------------------------------------------------------------------------
// Curves
// ---------------------------------------------------------------------------------------------------------
test("curve: LUT lookup with time range, clamps, NaN", () => {
  const C = DataDataInterfaces.NiagaraDataInterfaceCurve;
  const c = C.create({ class: "NiagaraDataInterfaceCurve", curve: { channels: 1, numSamples: 3, minTime: 1, maxTime: 3, invTimeRange: 0.5, lut: [0, 10, 30] } }, scope0());
  // RemappedX = clamp((x - 1) * 0.5, 0, 1) * 2; lerp(LUT[floor], LUT[next], frac)
  const xs = [2, 2.5, 0, 5, NaN, 1.4, 3];
  const call = run(c, { name: "SampleCurve", outputs: 1 }, xs.length, [{ f: xs }]);
  const r14 = f32(f32(f32(f32(1.4) - 1) * 0.5) * 2); // 0.39999998
  const exp = [10, 20, 0, 30, 30, f32(0 + f32(r14 * 10)), 30];
  assert.deepEqual(Array.from(call.outF[0].subarray(0, xs.length)), exp.map(f32));
});

test("curve: vector / vector2D / color channels interleaved, LUT defaults 0/1/1", () => {
  const v = DataDataInterfaces.NiagaraDataInterfaceVectorCurve.create(
    { class: "NiagaraDataInterfaceVectorCurve", curve: { channels: 3, numSamples: 2, minTime: 0, maxTime: 1, invTimeRange: 1, lut: [0, 1, 2, 10, 11, 12] } }, scope0());
  const call = run(v, { name: "SampleVectorCurve", outputs: 3 }, 1, [{ f: [0.25] }]);
  assert.deepEqual([call.outF[0][0], call.outF[1][0], call.outF[2][0]], [2.5, 3.5, 4.5]);
  // no time-range props: UE defaults LUTMinTime 0, LUTMaxTime 1, LUTInvTimeRange 1
  const col = DataDataInterfaces.NiagaraDataInterfaceColorCurve.create(
    { class: "NiagaraDataInterfaceColorCurve", props: {}, curve: { channels: 4, numSamples: 2, lut: [0, 0, 0, 0, 1, 2, 4, 8] } }, scope0());
  const c2 = run(col, { name: "SampleColorCurve", outputs: 4 }, 1, [{ f: [0.5] }]);
  assert.deepEqual([0, 1, 2, 3].map((k) => c2.outF[k][0]), [0.5, 1, 2, 4]);
  const v2 = DataDataInterfaces.NiagaraDataInterfaceVector2DCurve.create({ class: "NiagaraDataInterfaceVector2DCurve", curve: { channels: 2, numSamples: 1, lut: [3, 4] } }, scope0());
  const c3 = run(v2, { name: "SampleVector2DCurve", outputs: 2 }, 2, [{ f: [-1, 9] }]);
  assert.deepEqual([c3.outF[0][0], c3.outF[1][0], c3.outF[0][1], c3.outF[1][1]], [3, 4, 3, 4]);
});

test("curve: empty cooked LUT (numSamples 0) samples 0 on CPU and binds a 1-sample zero LUT on GPU", () => {
  const c = DataDataInterfaces.NiagaraDataInterfaceColorCurve.create({ class: "NiagaraDataInterfaceColorCurve", curve: { channels: 4, numSamples: 0, lut: [] } }, scope0());
  const r = run(c, { name: "SampleColorCurve", outputs: 4 }, 2, [{ f: [0.5, NaN] }]);
  assert.deepEqual([0, 1, 2, 3].flatMap((k) => [r.outF[k][0], r.outF[k][1]]), new Array(8).fill(0));
  const b = mkBind(5);
  c.gpu({ fields: fields("CurveLUTNumMinusOne", "LUTOffset") }, b);
  assert.deepEqual(b.consts, { CurveLUTNumMinusOne: [0], LUTOffset: [5] });
  assert.deepEqual(Array.from(b.statics[0]), [0, 0, 0, 0]);
});

test("curve: GPU binds LUT through StaticInputFloat", () => {
  const c = DataDataInterfaces.NiagaraDataInterfaceCurve.create({ class: "NiagaraDataInterfaceCurve", curve: { channels: 1, numSamples: 4, minTime: -1, maxTime: 1, invTimeRange: 0.5, lut: [1, 2, 3, 4] } }, scope0());
  const b = mkBind(736);
  c.gpu({ fields: fields("MinTime", "InvTimeRange", "CurveLUTNumMinusOne", "LUTOffset", { name: "MaxTime", bound: false }) }, b);
  assert.deepEqual(b.consts, { MinTime: [-1], InvTimeRange: [0.5], CurveLUTNumMinusOne: [3], LUTOffset: [736] });
  assert.deepEqual(Array.from(b.statics[0]), [1, 2, 3, 4]);
});

// ---------------------------------------------------------------------------------------------------------
// Vector field
// ---------------------------------------------------------------------------------------------------------
function vfScope(opts = {}) {
  const lib = new DIDataLibrary({});
  const voxels = new Float32Array(8 * 4);
  for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
    const i = ((z * 2 + y) * 2 + x) * 4;
    voxels[i] = x + 2 * y + 4 * z;
    voxels[i + 1] = 10;
    voxels[i + 2] = -x;
  }
  lib.addVectorField("/Game/VF", { size: [2, 2, 2], boundsMin: [0, 0, 0], boundsMax: [2, 2, 2], voxels, ...opts });
  return scope0({ library: { diData: lib } });
}
const vfDef = (tile) => ({ class: "NiagaraDataInterfaceVectorField", props: { Field: { path: "/Game/VF" }, bTileX: tile, bTileY: tile, bTileZ: tile } });

test("vector field: trilinear sample, voxel centres, tiling wrap vs clamp", () => {
  const vt = DataDataInterfaces.NiagaraDataInterfaceVectorField.create(vfDef(true), vfScope());
  const vc = DataDataInterfaces.NiagaraDataInterfaceVectorField.create(vfDef(false), vfScope());
  const pts = [[0.5, 0.5, 0.5], [1, 0.5, 0.5], [1, 1, 1], [0, 0.5, 0.5], [2.25, 0.5, 0.5], [1.5, 1.5, 1.5]];
  const X = pts.map((p) => p[0]), Y = pts.map((p) => p[1]), Z = pts.map((p) => p[2]);
  const ct = run(vt, { name: "SampleField", outputs: 3 }, pts.length, [{ f: X }, { f: Y }, { f: Z }]);
  const cc = run(vc, { name: "SampleField", outputs: 3 }, pts.length, [{ f: X }, { f: Y }, { f: Z }]);
  // coord = (p - min)/(max - min) * 2 - 0.5 per axis; value = x + 2y + 4z on the voxel lattice
  // (0.5,..): voxel (0,0,0) = 0. (1,..): x between voxels 0,1 -> 0.5. (1,1,1): mean of 0..7 = 3.5.
  // (0, .5, .5): x coord -0.5 -> tiled lerp(v(x=1)=1, v(x=0)=0, 0.5) = 0.5; clamped -> 0.
  // (2.25, ..): coord 1.75 -> tiled lerp(v1=1, v0=0, 0.75) = 0.25; clamped -> 1. (1.5,1.5,1.5): voxel (1,1,1) = 7.
  assert.deepEqual(Array.from(ct.outF[0].subarray(0, 6)), [0, 0.5, 3.5, 0.5, 0.25, 7]);
  assert.deepEqual(Array.from(cc.outF[0].subarray(0, 6)), [0, 0.5, 3.5, 0, 1, 7]);
  assert.deepEqual(Array.from(ct.outF[1].subarray(0, 6)), [10, 10, 10, 10, 10, 10]);
  assert.deepEqual(Array.from(cc.outF[2].subarray(0, 6)), [0, -0.5, -0.5, 0, -1, -1]);
});

test("vector field: no CPU access / missing asset -> zero; GPU binding", () => {
  const v = DataDataInterfaces.NiagaraDataInterfaceVectorField.create(vfDef(true), vfScope({ allowCPUAccess: false }));
  const c = run(v, { name: "SampleField", outputs: 3 }, 1, [{ f: [1] }, { f: [1] }, { f: [1] }]);
  assert.deepEqual([c.outF[0][0], c.outF[1][0], c.outF[2][0]], [0, 0, 0]);
  const m = DataDataInterfaces.NiagaraDataInterfaceVectorField.create(vfDef(true), scope0());
  assert.equal(m.missingAsset, true);
  const b = mkBind();
  const vt = DataDataInterfaces.NiagaraDataInterfaceVectorField.create(vfDef(true), vfScope());
  vt.gpu({ fields: fields({ name: "VectorFieldSampler", regClass: "s" }, { name: "VectorFieldTexture", regClass: "t" }, "MinBounds", "MaxBounds", "TilingAxes", "Dimensions") }, b);
  assert.deepEqual(b.consts, { MinBounds: [0, 0, 0], MaxBounds: [2, 2, 2], TilingAxes: [1, 1, 1], Dimensions: [2, 2, 2] });
  const t = b.res.VectorFieldTexture;
  assert.equal(t.dim, "3d");
  assert.equal(t.format, "half");
  assert.equal(f16ToF32(t.mips[0][7 * 4]), 7);
  assert.equal(b.res.VectorFieldSampler.address, "wrap");
});

// ---------------------------------------------------------------------------------------------------------
// Arrays
// ---------------------------------------------------------------------------------------------------------
test("array float3: Get clamps, Length, SetArrayElem (SkipSet, bounds)", () => {
  const a = DataDataInterfaces.NiagaraDataInterfaceArrayFloat3.create(
    { class: "NiagaraDataInterfaceArrayFloat3", props: { FloatData: [{ X: 1, Y: 2, Z: 3 }, { X: 4, Y: 5, Z: 6 }] } }, scope0());
  const g = run(a, { name: "Get", outputs: 3 }, 3, [U, { i: [-5, 7, 1] }]);
  assert.deepEqual([0, 1, 2].map((i) => [g.outF[0][i], g.outF[1][i], g.outF[2][i]]), [[1, 2, 3], [4, 5, 6], [4, 5, 6]]);
  assert.equal(run(a, { name: "Length", outputs: 1 }, 1, [U]).outI[0][0], 2);
  // inputs: Array, SkipSet, Index, Value
  run(a, { name: "SetArrayElem", outputs: 0 }, 3, [U, { i: [0, -1, 0] }, { i: [1, 0, 5] }, { f: [7, 70, 700] }, { f: [8, 80, 800] }, { f: [9, 90, 900] }]);
  const g2 = run(a, { name: "Get", outputs: 3 }, 2, [U, { i: [0, 1] }]);
  assert.deepEqual([g2.outF[0][0], g2.outF[0][1], g2.outF[1][1], g2.outF[2][1]], [1, 7, 8, 9]);
  const b = mkBind();
  a.gpu({ fields: fields({ name: "ArrayBuffer", regClass: "t" }, { name: "ArrayBufferParams", size: 8 }) }, b);
  assert.deepEqual(b.consts.ArrayBufferParams, [2, 1]);
  assert.deepEqual(Array.from(b.res.ArrayBuffer.data), [1, 2, 3, 7, 8, 9]);
  assert.equal(b.res.ArrayBuffer.components, 1);
});

test("array color / float / int32 / float2", () => {
  const c = DataDataInterfaces.NiagaraDataInterfaceArrayColor.create(
    { class: "NiagaraDataInterfaceArrayColor", props: { ColorData: [{ R: 0.5, G: 0.25, B: 1, A: 0.75, Hex: "x" }] } }, scope0());
  const g = run(c, { name: "Get", outputs: 4 }, 1, [U, { i: [3] }]);
  assert.deepEqual([0, 1, 2, 3].map((k) => g.outF[k][0]), [0.5, 0.25, 1, 0.75]);
  const b = mkBind();
  c.gpu({ fields: fields("ArrayBuffer", { name: "ArrayBufferParams", size: 8 }) }, b);
  assert.equal(b.res.ArrayBuffer.components, 4);
  const e = DataDataInterfaces.NiagaraDataInterfaceArrayInt32.create({ class: "NiagaraDataInterfaceArrayInt32", props: {} }, scope0());
  assert.equal(run(e, { name: "Get", outputs: 1 }, 1, [U, { i: [0] }]).outI[0][0], 0);
  assert.equal(run(e, { name: "Length", outputs: 1 }, 1, [U]).outI[0][0], 0);
  const b2 = mkBind();
  e.gpu({ fields: fields("ArrayBuffer", { name: "ArrayBufferParams", size: 8 }) }, b2);
  assert.deepEqual(b2.consts.ArrayBufferParams, [0, -1]);
  const f = DataDataInterfaces.NiagaraDataInterfaceArrayFloat.create({ class: "NiagaraDataInterfaceArrayFloat", props: { FloatData: [-250, 250] } }, scope0());
  assert.deepEqual(Array.from(run(f, { name: "Get", outputs: 1 }, 2, [U, { i: [1, 0] }]).outF[0].subarray(0, 2)), [250, -250]);
  const f2 = DataDataInterfaces.NiagaraDataInterfaceArrayFloat2.create({ class: "NiagaraDataInterfaceArrayFloat2", props: { FloatData: [{ X: 0, Y: 1 }, { X: 2, Y: 3 }] } }, scope0());
  const g2 = run(f2, { name: "Get", outputs: 2 }, 1, [U, { i: [1] }]);
  assert.deepEqual([g2.outF[0][0], g2.outF[1][0]], [2, 3]);
});

// ---------------------------------------------------------------------------------------------------------
// Particle read
// ---------------------------------------------------------------------------------------------------------
function mkEmitter(name, gpuState) {
  const layout = [
    { name: "Age", type: "NiagaraFloat", floatStart: 0, numFloat: 1, intStart: 0, numInt: 0 },
    { name: "Position", type: "NiagaraPosition", floatStart: 1, numFloat: 3, intStart: 0, numInt: 0 },
    { name: "ID", type: "NiagaraID", floatStart: 4, numFloat: 0, intStart: 0, numInt: 2 },
  ];
  const fc = [new Float32Array([0.1, 0.2, 0.3]), new Float32Array([1, 2, 3]), new Float32Array([10, 20, 30]), new Float32Array([100, 200, 300])];
  const ic = [new Int32Array([4, 9, 2]), new Int32Array([7, 8, 8])];
  return { name, gpu: !!gpuState, gpuState, layout, data: { count: 3, floatComponents: fc, intComponents: ic, halfComponents: [] } };
}
function prScope(src, self) {
  const ems = [src, self].filter(Boolean);
  const emitter = self ? { ...self, findEmitter: (n) => ems.find((e) => e.name === n) ?? null } : null;
  return scope0({ system: { key: "/Game/T", emitters: ems }, emitter });
}

test("particle read CPU: num, float / position by index, ID at spawn index, self", () => {
  const src = mkEmitter("Src");
  const self = mkEmitter("Me");
  const pr = DataDataInterfaces.NiagaraDataInterfaceParticleRead.create({ class: "NiagaraDataInterfaceParticleRead", props: { EmitterName: "Src" } }, prScope(src, self));
  assert.equal(run(pr, { name: "Get Num Particles", outputs: 1 }, 1, [U]).outI[0][0], 3);
  const a = run(pr, { name: "Get Float By Index", outputs: 2, FunctionSpecifiers: [{ Key: "Attribute", Value: "Age" }] }, 3, [U, { i: [1, 3, -1] }]);
  assert.deepEqual(Array.from(a.outI[0].subarray(0, 3)), [-1, 0, 0]);
  assert.deepEqual(Array.from(a.outF[1].subarray(0, 3)), [f32(0.2), 0, 0]);
  const p = run(pr, { name: "Get Position By Index", outputs: 4, FunctionSpecifiers: [{ Key: "Attribute", Value: "position" }] }, 1, [U, { i: [2] }]);
  assert.deepEqual([p.outI[0][0], p.outF[1][0], p.outF[2][0], p.outF[3][0]], [-1, 3, 30, 300]);
  const missing = run(pr, { name: "Get Float By Index", outputs: 2, FunctionSpecifiers: [{ Key: "Attribute", Value: "Nope" }] }, 1, [U, { i: [0] }]);
  assert.equal(missing.outI[0][0], 0);
  // derived spawned IDs: newest acquire tag (8) -> particles 1, 2 -> ID indices 9, 2
  const s = run(pr, { name: "Get ID At Spawn Index", outputs: 3 }, 3, [U, { i: [0, 1, 2] }]);
  assert.deepEqual([0, 1, 2].map((i) => [s.outI[0][i], s.outI[1][i], s.outI[2][i]]), [[-1, 9, 8], [-1, 2, 8], [0, -1, -1]]);
  src.spawnedIDs = new Int32Array([5]);
  src.idAcquireTag = 11;
  const s2 = run(pr, { name: "Get ID At Spawn Index", outputs: 3 }, 1, [U, { i: [0] }]);
  assert.deepEqual([s2.outI[0][0], s2.outI[1][0], s2.outI[2][0]], [-1, 5, 11]);
  const me = DataDataInterfaces.NiagaraDataInterfaceParticleRead.create({ class: "NiagaraDataInterfaceParticleRead", props: {} }, prScope(src, self));
  assert.equal(me.source().name, "Me");
});

test("particle read GPU: source buffers, strides, attribute indices; CPU source -> -1", () => {
  const fr = { kind: "buffer", format: "float", data: new Float32Array(4) };
  const gs = { floatRes: fr, intRes: { kind: "buffer", format: "sint", data: new Int32Array(4) }, idToIndexRes: null, strideFloat: 64, strideInt: 32, instanceCountOffset: 5, numSpawned: 2, acquireTag: 9 };
  const src = mkEmitter("Src", gs);
  const pr = DataDataInterfaces.NiagaraDataInterfaceParticleRead.create({ class: "NiagaraDataInterfaceParticleRead", props: { EmitterName: "Src" } }, prScope(src, mkEmitter("Me")));
  const b = mkBind();
  pr.gpu({
    arrays: { AttributeNames: ["None", "Age", "ID", "position", "Missing"] },
    fields: fields("InstanceCountOffset", "InputFloatBuffer", "InputIntBuffer", "ParticleStrideFloat", "ParticleStrideHalf", { name: "AttributeCompressed", size: 4 }, { name: "AttributeIndices", size: 32 }, "NumSpawnedParticles", "SpawnedParticlesAcquireTag"),
  }, b);
  assert.deepEqual(b.consts, {
    InstanceCountOffset: [5], ParticleStrideFloat: [64], ParticleStrideHalf: [32], AttributeCompressed: [1],
    AttributeIndices: [-1, 0, 0, 1, -1, -1, -1, -1], NumSpawnedParticles: [2], SpawnedParticlesAcquireTag: [9],
  });
  assert.equal(b.res.InputFloatBuffer, fr);
  const cpuSrc = mkEmitter("Src");
  const pr2 = DataDataInterfaces.NiagaraDataInterfaceParticleRead.create({ class: "NiagaraDataInterfaceParticleRead", props: { EmitterName: "Src" } }, prScope(cpuSrc, mkEmitter("Me")));
  const b2 = mkBind();
  pr2.gpu({ arrays: {}, fields: fields("InstanceCountOffset", "InputFloatBuffer") }, b2);
  assert.deepEqual(b2.consts.InstanceCountOffset, [-1]);
  assert.equal(b2.res.InputFloatBuffer.count, 0);
});

// ---------------------------------------------------------------------------------------------------------
// Camera, fast path, emitter properties, mesh renderer info, debug draw
// ---------------------------------------------------------------------------------------------------------
test("camera: position / forward / up / right (UE left-handed)", () => {
  const c = DataDataInterfaces.NiagaraDataInterfaceCamera.create({ class: "NiagaraDataInterfaceCamera", props: {} }, scope0());
  c.tick({ camera: { positionUE: [100, 200, 300], forwardUE: [0, 1, 0], upUE: [0, 0, 1], fovDeg: 60 } });
  const r = run(c, { name: "GetCameraPropertiesCPU/GPU", outputs: 12 }, 1, [U]);
  // yaw 90: forward +Y, right = RotateVector(+Y) = -X
  assert.deepEqual(Array.from({ length: 12 }, (_, k) => r.outF[k][0]), [100, 200, 300, 0, 1, 0, 0, 0, 1, -1, 0, 0]);
  const b = mkBind();
  c.gpu({ fields: fields({ name: "SystemLWCTile", size: 12 }) }, b);
  assert.deepEqual(b.consts.SystemLWCTile, [0, 0, 0]);
});

test("fast path: FastMatrixToQuaternion = FQuat(FMatrix)", () => {
  const s = f32(Math.SQRT1_2);
  assert.deepEqual(matrixToQuat([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), [0, 0, 0, 1]);
  // yaw 90 rotation matrix rows X=(0,1,0) Y=(-1,0,0) Z=(0,0,1): W = 0.5*sqrt(2), Z = (M01 - M10) * 0.5/sqrt(2)
  const q = matrixToQuat([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1]);
  assert.ok(Math.abs(q[2] - s) < 1e-7 && Math.abs(q[3] - s) < 1e-7 && q[0] === 0 && q[1] === 0, String(q));
  // 180 deg about X (trace -1 branch): (1, 0, 0, 0)
  assert.deepEqual(matrixToQuat([1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1]), [1, 0, 0, 0]);
  assert.deepEqual(matrixToQuat(new Array(16).fill(0)), [0, 0, 0, 1]);
  const fp = DataDataInterfaces.FastPathLibrary.create(null, scope0());
  const vals = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const r = run(fp, { name: "FastMatrixToQuaternion", outputs: 4 }, 1, vals.map((v) => ({ f: [v] })));
  assert.ok(Math.abs(r.outF[2][0] - s) < 1e-7 && Math.abs(r.outF[3][0] - s) < 1e-7);
});

test("emitter properties: SetFixedBounds; debug draw no-op", () => {
  const self = { name: "Me" };
  const ep = DataDataInterfaces.NiagaraDataInterfaceEmitterProperties.create(
    { class: "NiagaraDataInterfaceEmitterProperties", props: { EmitterBinding: { BindingMode: "ENiagaraDataInterfaceEmitterBindingMode::Self" } } }, scope0({ emitter: self }));
  run(ep, { name: "SetFixedBounds", outputs: 0 }, 1, [U, { i: [-1] }, { i: [-1] }, { f: [-1] }, { f: [-2] }, { f: [-3] }, { f: [1] }, { f: [2] }, { f: [3] }]);
  assert.deepEqual(self.fixedBoundsOverride, { min: [-1, -2, -3], max: [1, 2, 3] });
  const dd = DataDataInterfaces.NiagaraDataInterfaceDebugDraw.create({}, scope0());
  run(dd, { name: "DrawBox", outputs: 0 }, 1, new Array(16).fill(null));
});

test("mesh renderer info: bounds x renderer mesh scale, GPU buffer stride 6", () => {
  const lib = new DIDataLibrary({});
  lib.index = { meshBounds: { "/Game/M": { min: [-1, -2, -3], max: [1, 2, 3] } } };
  const sc = scope0({ library: { diData: lib }, system: { emitters: [{ renderers: [{ export: 5, meshes: [{ Mesh: { path: "/Game/M" }, Scale: { X: 2, Y: 1, Z: 0.5 } }] }] }] } });
  const m = DataDataInterfaces.NiagaraDataInterfaceMeshRendererInfo.create({ class: "NiagaraDataInterfaceMeshRendererInfo", props: { MeshRenderer: { export: 5 } } }, sc);
  const b = mkBind();
  m.gpu({ fields: fields("NumMeshes", "MeshDataBuffer") }, b);
  assert.deepEqual(b.consts.NumMeshes, [1]);
  assert.deepEqual(Array.from(b.res.MeshDataBuffer.data), [-2, -2, -1.5, 2, 2, 1.5]);
});

// ---------------------------------------------------------------------------------------------------------
// Grids / render targets
// ---------------------------------------------------------------------------------------------------------
test("grid2D: SetNumCells / GetNumCells, named attributes, ping-pong + clear", () => {
  const g = DataDataInterfaces.NiagaraDataInterfaceGrid2DCollection.create({ class: "NiagaraDataInterfaceGrid2DCollection", props: { NumAttributes: 1 } }, scope0());
  assert.deepEqual(g.iterationSize(), [3, 3, 1]);
  const s = run(g, { name: "SetNumCells", outputs: 1 }, 1, [U, { i: [16] }, { i: [8] }]);
  assert.equal(s.outI[0][0], -1);
  assert.equal(run(g, { name: "SetNumCells", outputs: 1 }, 1, [U, { i: [-1] }, { i: [8] }]).outI[0][0], 0);
  const n = run(g, { name: "GetNumCells", outputs: 2 }, 1, [U]);
  assert.deepEqual([n.outI[0][0], n.outI[1][0]], [16, 8]);
  // CellSize = WorldBBoxSize.X / NumCellsX = 100/16; bbox re-derived = (100, 50)
  assert.deepEqual(g.bbox, [100, 50]);
  const b = mkBind();
  const abi = {
    arrays: { AttributeNames: ["None", "A", "B", "A"], AttributeIndices: [4294967295, 1, 1, 1] },
    fields: fields("NumAttributes", { name: "NumCells", size: 8 }, { name: "P8", size: 64 }, "Grid", "OutputGrid"),
  };
  g.preStage({ isOutput: true, isIterationSource: true });
  g.gpu(abi, b);
  assert.deepEqual(b.consts.NumAttributes, [3]);
  assert.deepEqual(b.consts.NumCells, [16, 8]);
  assert.deepEqual(b.consts.P8.slice(0, 5), [-1, 1, 2, 1, -1]);
  assert.notEqual(b.res.Grid, b.res.OutputGrid);
  assert.equal(b.res.OutputGrid.layers, 3);
  b.res.OutputGrid.mips[0][5] = 42;
  g.postStage({ isOutput: true, isIterationSource: true });
  assert.equal(g.texture.mips[0][5], 42);
  // non-iteration output stage clears the destination (the old current buffer)
  g.texture.mips[0][5] = 42;
  g.preStage({ isOutput: true, isIterationSource: false });
  const b2 = mkBind();
  g.gpu(abi, b2);
  assert.equal(b2.res.OutputGrid.mips[0].every((v) => v === 0), true);
  assert.equal(b2.res.Grid.mips[0][5], 42);
});

test("render target 2D / volume, rasterization grid, grid3D", () => {
  const rt = DataDataInterfaces.NiagaraDataInterfaceRenderTarget2D.create(
    { class: "NiagaraDataInterfaceRenderTarget2D", props: { Size: { X: 4, Y: 4 }, OverrideRenderTargetFormat: "ETextureRenderTargetFormat::RTF_RGBA32f", bOverrideFormat: true } }, scope0());
  assert.equal(run(rt, { name: "SetRenderTargetSize", outputs: 1 }, 1, [U, { i: [0] }, { i: [4] }]).outI[0][0], 0);
  assert.equal(run(rt, { name: "SetRenderTargetSize", outputs: 1 }, 1, [U, { i: [64] }, { i: [32] }]).outI[0][0], -1);
  const b = mkBind();
  rt.gpu({ fields: fields({ name: "TextureSize", size: 8 }, "RWOutput") }, b);
  assert.deepEqual(b.consts.TextureSize, [64, 32]);
  assert.deepEqual([b.res.RWOutput.width, b.res.RWOutput.height, b.res.RWOutput.format, b.res.RWOutput.components], [64, 32, "float", 4]);
  assert.deepEqual(rt.iterationSize(), [64, 32, 1]);
  const rv = DataDataInterfaces.NiagaraDataInterfaceRenderTargetVolume.create(
    { class: "NiagaraDataInterfaceRenderTargetVolume", props: { Size: { X: 1, Y: 1, Z: 1 }, OverrideRenderTargetFormat: "ETextureRenderTargetFormat::RTF_R16f", bOverrideFormat: true } }, scope0());
  run(rv, { name: "SetRenderTargetSize", outputs: 1 }, 1, [U, { i: [8] }, { i: [4] }, { i: [2] }]);
  assert.deepEqual([rv.texture.width, rv.texture.height, rv.texture.depth, rv.texture.format, rv.texture.components], [8, 4, 2, "half", 1]);
  const rg = DataDataInterfaces.NiagaraDataInterfaceRasterizationGrid3D.create({ class: "NiagaraDataInterfaceRasterizationGrid3D", props: { Precision: 1000, ResetValue: 21000 } }, scope0());
  run(rg, { name: "SetNumCells", outputs: 1 }, 1, [U, { i: [4] }, { i: [4] }, { i: [4] }]);
  rg.preStage({ isOutput: true });
  assert.equal(rg.texture.mips[0][63], 21000);
  run(rg, { name: "SetFloatResetValue", outputs: 1 }, 1, [U, { f: [2.5] }]);
  rg.preStage({ isOutput: true });
  assert.equal(rg.texture.mips[0][0], 2500);
  const b3 = mkBind();
  rg.gpu({ fields: fields({ name: "NumCells", size: 12 }, "Precision", "PerGridBuffer", "OutputIntGrid") }, b3);
  assert.deepEqual(b3.consts, { NumCells: [4, 4, 4], Precision: [1000] });
  assert.equal(b3.res.OutputIntGrid.format, "sint");
  const g3 = DataDataInterfaces.NiagaraDataInterfaceGrid3DCollection.create({ class: "NiagaraDataInterfaceGrid3DCollection", props: {} }, scope0());
  run(g3, { name: "SetNumCells", outputs: 1 }, 1, [U, { i: [5] }, { i: [6] }, { i: [7] }]);
  const n3 = run(g3, { name: "GetNumCells", outputs: 3 }, 1, [U]);
  assert.deepEqual([n3.outI[0][0], n3.outI[1][0], n3.outI[2][0]], [5, 6, 7]);
  g3.preStage({ isOutput: true, isIterationSource: true });
  const b4 = mkBind();
  g3.gpu({ fields: fields({ name: "R17", regClass: "u" }) }, b4);
  assert.deepEqual([b4.res.R17.width, b4.res.R17.height, b4.res.R17.depth], [5, 6, 7]);
});

// ---------------------------------------------------------------------------------------------------------
// Data-backed checks (wukong-all exports)
// ---------------------------------------------------------------------------------------------------------
const VFX2 = process.env.WUKONG_VFX2 || "C:/Users/11111/project/3a_games/wukong-all/extract/artifacts/vfx2";
const DIDATA = path.join(VFX2, "didata");
if (existsSync(path.join(DIDATA, "index.json"))) {
  const lib = new DIDataLibrary({ readFile: (rel) => fsp.readFile(path.join(DIDATA, rel)) });
  const keys = { vectorFields: ["/Niagara/VectorFields/Assets/TilingCurl32"], textures: ["/Game/00MainHZ/VFXRes/Meshes/GroundFracture/01/T_GroundFracture01", "/Game/00MainHZ/VFXRes/Textures/Coords/T_Turbulence_AdditiveWarp_Linear"] };
  await atest("didata: TilingCurl32 loads; CPU sample at voxel centres = voxel data", async () => {
    await lib.preload(keys);
    const vf = lib.vectorField(keys.vectorFields[0]);
    assert.deepEqual(vf.size, [32, 32, 32]);
    assert.equal(vf.voxels.length, 32 ** 3 * 4);
    const sc = scope0({ library: { diData: lib } });
    const di = DataDataInterfaces.NiagaraDataInterfaceVectorField.create({ class: "NiagaraDataInterfaceVectorField", props: { Field: { path: keys.vectorFields[0] }, bTileX: true, bTileY: true, bTileZ: true } }, sc);
    const [mn, mx] = [vf.boundsMin, vf.boundsMax];
    const o = [0, 0, 0];
    for (const [x, y, z] of [[0, 0, 0], [31, 5, 17], [12, 31, 30]]) {
      const p = [x, y, z].map((v, a) => mn[a] + ((v + 0.5) / 32) * (mx[a] - mn[a]));
      di.sample(p[0], p[1], p[2], o);
      const i = ((z * 32 + y) * 32 + x) * 4;
      for (let c = 0; c < 3; c++) assert.ok(Math.abs(o[c] - vf.voxels[i + c]) < 1e-5, `${x},${y},${z} c${c}: ${o[c]} vs ${vf.voxels[i + c]}`);
    }
  });
  await atest("didata: data textures (RGBA16F verbatim, BC7 decoded + sRGB->linear)", async () => {
    const t = lib.texture(keys.textures[0]);
    assert.equal(t.res.format, "half");
    assert.deepEqual([t.width, t.height, t.mips.length], [60, 1, 1]);
    assert.equal(t.sampler.filter, "point");
    const b7 = lib.texture(keys.textures[1]);
    assert.equal(b7.res.format, "float");
    assert.equal(b7.mips.length, 11);
    assert.equal(b7.mips[10].data.length, 4);
    assert.ok(b7.mips[0].data.every((v) => v >= 0 && v <= 1));
  });
}
const RAW = path.join(VFX2, "raw");
if (existsSync(RAW)) {
  test("raw curves: sampling at the LUT sample times returns the LUT samples", () => {
    const files = readdirSync(RAW).filter((f) => f.startsWith("00Main.VFX.Characters.BSD")).slice(0, 40);
    let curves = 0;
    let emptyLuts = 0;
    let worst = 0;
    for (const f of files) {
      const raw = JSON.parse(readFileSync(path.join(RAW, f), "utf8"));
      for (const di of Object.values(raw.dataInterfaces)) {
        const C = DataDataInterfaces[di.class];
        if (!di.curve || !C) continue;
        const inst = C.create(di, scope0());
        const { numSamples, channels, lut } = di.curve;
        assert.equal(inst.numSamples, Math.max(1, numSamples));
        if (!numSamples) {
          for (let c = 0; c < channels; c++) assert.equal(inst.sample(0.5, c), 0);
          emptyLuts++;
          continue;
        }
        if (di.props.LUTNumSamplesMinusOne != null) assert.equal(numSamples - 1, di.props.LUTNumSamplesMinusOne);
        for (let k = 0; k < numSamples; k++) {
          const x = inst.minTime + (numSamples > 1 ? k / (numSamples - 1) / inst.invTimeRange : 0);
          for (let c = 0; c < channels; c++) {
            const want = Number(lut[k * channels + c]);
            const got = inst.sample(x, c);
            const neighbour = Number(lut[Math.min(k + 1, numSamples - 1) * channels + c]);
            if (Number.isNaN(want) || Number.isNaN(neighbour)) continue; // cooked LUTs with NaN samples exist
            worst = Math.max(worst, Math.abs(got - want) / Math.max(1e-6, Math.abs(neighbour - want) + 1e-6));
            assert.ok(Math.abs(got - want) <= Math.abs(neighbour - want) * 1e-3 + 1e-6, `${f} ${di.name} k${k}: ${got} vs ${want}`);
          }
        }
        curves++;
      }
    }
    assert.ok(curves > 100, `only ${curves} curves`);
  });
}

console.log(`test-niagara-di-data: ${passed} passed`);
