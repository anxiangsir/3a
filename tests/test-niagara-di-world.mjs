// World data interfaces (SkeletalMesh, StaticMesh, CollisionQuery, AsyncGpuTrace, GBuffer) against hand-computed results.
//
//   bun tests/test-niagara-di-world.mjs
//
// Optional (Windows, wukong-all present): GPU buffer layouts are checked by running the cooked SM5 shaders through
// DxbcToJs — see the "cooked shader" section at the end (skipped when the shader files are missing).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { RandomStream } from "../packages/action-3d/niagara/VectorVM.js";
import {
  WorldDataInterfaces, GlobalDistanceField, loadGdf, TriangleBvh, createMeshCollision, createTestWorld, deviceZFromSceneDepth,
  bindWorldResourceTable, staticMeshAssetFromGlb, threeMatrixToUE,
} from "../packages/action-3d/niagara/di/WorldDIs.js";
import { quatMul, quatRotate, transformToMatrix, buildAliasTable, rand4Hash, aliasSample } from "../packages/action-3d/niagara/di/WorldMath.js";

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log("ok   ", name);
  } catch (e) {
    console.log("FAIL ", name);
    throw e;
  }
}
const near = (a, b, eps = 1e-3, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);
const near3 = (a, b, eps = 1e-3, msg = "") => b.forEach((v, i) => near(a[i], v, eps, `${msg}[${i}]`));

// ------------------------------------------------------------------------------------------------
// VM external call double: inputs/outputs per 32-bit component, float and int views over the same memory.

function makeCall(inputs, numOutputs, n, ctx = { random: new RandomStream(7) }) {
  const view = (vals) => {
    const buf = new ArrayBuffer(Math.max(n, 1) * 4), f = new Float32Array(buf), i = new Int32Array(buf);
    if (vals) for (let k = 0; k < n; k++) {
      const v = Array.isArray(vals) ? vals[k] : vals;
      if (typeof v === "object") i[k] = v.i; else f[k] = v;
    }
    return { f, i };
  };
  const ins = inputs.map(view), outs = Array.from({ length: numOutputs }, () => view(null));
  return {
    n, chunkStart: 0, startInstance: 0, ctx,
    inF: ins.map((v) => v.f), inI: ins.map((v) => v.i), inConst: ins.map(() => -1),
    outF: outs.map((v) => v.f), outI: outs.map((v) => v.i),
  };
}
const int = (i) => ({ i });
const run = (di, name, inputs, numOutputs, n = 1, ctx) => {
  const fn = di.cpu({ name, inputs: inputs.length, outputs: numOutputs });
  assert.ok(fn, `cpu(${name})`);
  const call = makeCall(inputs, numOutputs, n, ctx);
  fn(call);
  return call;
};
const outs = (call, from, count, i = 0) => Array.from({ length: count }, (_, k) => call.outF[from + k][i]);

// ------------------------------------------------------------------------------------------------
// Math

const S45 = Math.SQRT1_2;
const qY90 = [0, S45, 0, S45], qZ90 = [0, 0, S45, S45];

test("quat rotate / multiply / FTransform matrix (UE conventions)", () => {
  near3(quatRotate(qY90, 0, 0, 100, [0, 0, 0]), [100, 0, 0]);
  near3(quatRotate(qZ90, 100, 0, 0, [0, 0, 0]), [0, 100, 0]);
  // (a ⊗ b) applies b first
  const q = quatMul(qZ90, qY90);
  near3(quatRotate(q, 0, 0, 1, [0, 0, 0]), quatRotate(qZ90, ...quatRotate(qY90, 0, 0, 1, [0, 0, 0]), [0, 0, 0]));
  const m = transformToMatrix({ translation: [1, 2, 3], rotation: qZ90, scale: [2, 2, 2] });
  // row-vector: (1,0,0) -> rotZ90*2 = (0,2,0) + t
  near3([m[0] + m[12], m[1] + m[13], m[2] + m[14]], [1, 4, 3]);
});

test("alias table reproduces the weights exactly", () => {
  const w = [1, 2, 3, 4];
  const t = buildAliasTable(w);
  const p = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) { p[i] += t.prob[i] / 4; p[t.alias[i]] += (1 - t.prob[i]) / 4; }
  near3(p, [0.1, 0.2, 0.3, 0.4], 1e-6);
  assert.equal(aliasSample(t, 0.99, 0.0), 3);
});

test("FNDIRandomHelper rand4 hash matches a BigInt transcription", () => {
  const M = (x) => BigInt.asIntN(32, x);
  const ref = (c, a, b, d) => {
    let v = [c, a, b, d].map((x) => M(BigInt(x) * 1664525n + 1013904223n));
    for (let k = 0; k < 2; k++) {
      v[0] = M(v[0] + v[1] * v[3]); v[1] = M(v[1] + v[2] * v[0]); v[2] = M(v[2] + v[0] * v[1]); v[3] = M(v[3] + v[1] * v[2]);
    }
    return v.map((x) => { const u = Number(BigInt.asUintN(32, x) >> 9n); return u / 8388608; });
  };
  for (const args of [[0, 1, 2, 3], [5, -7, 123456, 99], [77, 2147483647, -2147483648, 1]]) near3(Array.from(rand4Hash(...args)), ref(...args), 1e-7);
});

// ------------------------------------------------------------------------------------------------
// Skeletal mesh fixture
//   bones: root (0) at the origin, b1 (1) at (0,0,100). Bind pose = identity rotations.
//   vertices v0 (0,0,0) root, v1 (100,0,0) root, v2 (0,0,200) b1, v3 (0,0,150) 0.6 root + 0.4 b1
//   triangles t0 = (0,1,2), t1 = (1,3,2); sections t0 | t1; socket FX_tip on b1 at (0,0,50)
//   tick 1: bind pose, component at (990,2000,0) yaw 90°; tick 2: b1 rotated 90° about +Y, component at (1000,2000,0)

function skelAsset() {
  const inv = new Float64Array(32);
  inv.set(transformToMatrix({ translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }), 0);
  inv.set(transformToMatrix({ translation: [0, 0, -100], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }), 16);
  return {
    positions: Float32Array.of(0, 0, 0, 100, 0, 0, 0, 0, 200, 0, 0, 150),
    indices: Uint32Array.of(0, 1, 2, 1, 3, 2),
    tangentX: Float32Array.of(1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0),
    tangentZ: Float32Array.of(0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1),
    uvs: [Float32Array.of(0, 0, 1, 0, 0, 1, 0.5, 0.5)],
    colors: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 51, 102, 153, 204),
    sections: [{ firstIndex: 0, numTriangles: 1 }, { firstIndex: 3, numTriangles: 1 }],
    skinIndices: Uint16Array.of(0, 0, 0, 0, 1, 0, 0, 1), skinWeights: Float32Array.of(1, 0, 1, 0, 1, 0, 0.6, 0.4), influences: 2,
    bones: [{ name: "root", parent: -1 }, { name: "b1", parent: 0 }],
    invBindMatrices: inv,
    sockets: [{ name: "FX_tip", bone: "b1", translation: [0, 0, 50], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }],
  };
}

function skelSource() {
  const src = {
    asset: skelAsset(),
    componentTransform: { translation: [990, 2000, 0], rotation: qZ90, scale: [1, 1, 1] },
    bonePose: Float32Array.of(0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 100, 0, 0, 0, 1, 1, 1, 1),
  };
  return src;
}

function skelDI(props = {}, source = skelSource()) {
  const world = createTestWorld({ skeletalMesh: source });
  const def = { export: 1, class: "NiagaraDataInterfaceSkeletalMesh", name: "User.GS_EfxSelfSkeletalMesh", props };
  const di = WorldDataInterfaces.NiagaraDataInterfaceSkeletalMesh.create(def, { system: { key: "/Game/Test" }, emitter: null, world });
  di.tick({ tickCounter: 1, deltaTime: 0.1 });
  source.componentTransform = { translation: [1000, 2000, 0], rotation: qZ90, scale: [1, 1, 1] };
  source.bonePose.set([0, 0, 100, ...qY90, 1, 1, 1], 10);
  di.tick({ tickCounter: 2, deltaTime: 0.1 });
  return { di, world, source };
}

test("SkeletalMesh: user parameter name reaches world.skeletalMesh", () => {
  const { world } = skelDI();
  assert.deepEqual(world.calls[0], ["skeletalMesh", "User.GS_EfxSelfSkeletalMesh"]);
});

test("SkeletalMesh: GetSkinnedTriangleDataWS (position, velocity, normal, binormal, tangent)", () => {
  const { di } = skelDI();
  const c = run(di, "GetSkinnedTriangleDataWS", [int(0), int(0), 0, 0, 1], 15);
  // v2: b1 rotated 90° about Y -> (100,0,100); yaw 90 -> (0,100,100); + (1000,2000,0)
  near3(outs(c, 0, 3), [1000, 2100, 100]);
  // prev: bind pose (0,0,200) at (990,2000,0) -> (990,2000,200); v = ((10,100,-100)) / 0.1
  near3(outs(c, 3, 3), [100, 1000, -1000], 1e-2);
  near3(outs(c, 6, 3), [0, 1, 0]); // TZ (0,0,1) -> rotY (1,0,0) -> yaw (0,1,0)
  near3(outs(c, 9, 3), [-1, 0, 0]); // B = cross(TZ, TX) = (0,1,0) -> yaw (-1,0,0)
  near3(outs(c, 12, 3), [0, 0, -1]); // T' = cross(B, TZ) = (0,0,-1)
});

test("SkeletalMesh: GetSkinnedTriangleData (component space) blends weights /255", () => {
  const { di } = skelDI();
  const c = run(di, "GetSkinnedTriangleData", [int(0), int(1), 0, 1, 0], 15);
  // v3: 153/255 * (0,0,150) + 102/255 * ((50,0,0)+(0,0,100)) = (20, 0, 130)
  near3(outs(c, 0, 3), [20, 0, 130]);
  // prev: bind pose (0,0,150) -> v = (20,0,-20)/0.1
  near3(outs(c, 3, 3), [200, 0, -200], 1e-2);
});

test("SkeletalMesh: interpolated triangle data lerps from previous", () => {
  const { di } = skelDI();
  const c = run(di, "GetSkinnedTriangleDataWSInterpolated", [int(0), int(0), 0, 0, 1, 0.5], 15);
  near3(outs(c, 0, 3), [995, 2050, 150]);
  near3(outs(c, 3, 3), [50, 500, -500], 1e-2); // (lerped - prev) / dt
});

test("SkeletalMesh: GetTriangleData is the reference pose", () => {
  const { di } = skelDI();
  const c = run(di, "GetTriangleData", [int(0), int(0), 0.25, 0.25, 0.5], 12);
  near3(outs(c, 0, 3), [25, 0, 100]);
  near3(outs(c, 3, 3), [0, 0, 1]);
  near3(outs(c, 6, 3), [0, 1, 0]); // cross((0,0,1),(1,0,0)) = (0,1,0)
  near3(outs(c, 9, 3), [1, 0, 0]);
});

test("SkeletalMesh: bones, sockets, filters", () => {
  const { di } = skelDI({ FilteredBones: ["b1", "missing"], FilteredSockets: ["FX_tip"] });
  const one = (name, inputs) => run(di, name, inputs, 1).outI[0][0];
  assert.equal(one("GetFilteredBoneCount", [int(0)]), 1);
  assert.equal(one("GetFilteredBone", [int(0), int(5)]), 1);
  assert.equal(one("GetFilteredSocketCount", [int(0)]), 1);
  assert.equal(one("GetFilteredSocket", [int(0), int(0)]), 2);
  assert.equal(one("GetFilteredSocketOrBoneCount", [int(0)]), 2);
  assert.equal(one("GetFilteredSocketOrBone", [int(0), int(0)]), 1);
  assert.equal(one("GetFilteredSocketOrBone", [int(0), int(1)]), 2);
  assert.equal(one("GetParentBone", [int(0), int(1)]), 0);
  assert.equal(one("GetParentBone", [int(0), int(0)]), -1);
  assert.equal(one("IsValidBone", [int(0), int(1)]), -1);
  assert.equal(one("IsValidBone", [int(0), int(2)]), 0);
  // bone 1: (0,0,100) -> yaw -> (0,0,100) + (1000,2000,0); prev (990,2000,100)
  let c = run(di, "GetSkinnedBoneDataWS", [int(0), int(1)], 10);
  near3(outs(c, 0, 3), [1000, 2000, 100]);
  near3(outs(c, 3, 4), Array.from(quatMul(qZ90, qY90)));
  near3(outs(c, 7, 3), [100, 0, 0], 1e-2);
  // socket (index 2): b1 · (0,0,50) = (50,0,100) -> yaw (0,50,100) + t
  c = run(di, "GetSkinnedBoneDataWS", [int(0), int(2)], 10);
  near3(outs(c, 0, 3), [1000, 2050, 100]);
  c = run(di, "GetSkinnedBoneData", [int(0), int(2)], 10);
  near3(outs(c, 0, 3), [50, 0, 100]);
  near3(outs(c, 3, 4), qY90);
  c = run(di, "GetSkinnedBoneDataWSInterpolated", [int(0), int(1), 0.5], 10);
  near3(outs(c, 0, 3), [995, 2000, 100]);
  near3(outs(c, 7, 3), [50, 0, 0], 1e-2);
});

test("SkeletalMesh: filtered sockets override from the source (B1 OverrideSKMSockets)", () => {
  const src = skelSource();
  src.filteredSocketsOverride = ["FX_tip", "b1"];
  const { di } = skelDI({ FilteredSockets: [] }, src);
  assert.equal(run(di, "GetFilteredSocketCount", [int(0)], 1).outI[0][0], 2);
  // "b1" names a bone: socket at the bone itself
  near3(outs(run(di, "GetSkinnedBoneData", [int(0), int(3)], 10), 0, 3), [0, 0, 100]);
});

test("SkeletalMesh: UV, colour, triangle validity", () => {
  const { di } = skelDI();
  let c = run(di, "GetTriUV", [int(0), int(1), 0.5, 0.25, 0.25, int(0)], 2);
  near3(outs(c, 0, 2), [0.5 * 1 + 0.25 * 0.5 + 0, 0.25 * 0.5 + 0.25 * 1]);
  c = run(di, "GetTriColor", [int(0), int(1), 0, 1, 0], 4);
  near3(outs(c, 0, 4), [0.2, 0.4, 0.6, 0.8]);
  c = run(di, "GetTriUV", [int(0), int(99), 1, 0, 0, int(7)], 2); // clamped tri 1, uv set 0 -> v1
  near3(outs(c, 0, 2), [1, 0]);
  assert.equal(run(di, "IsValidTriCoord", [int(0), int(1), 0, 0, 0], 1).outI[0][0], -1);
  assert.equal(run(di, "IsValidTriCoord", [int(0), int(2), 0, 0, 0], 1).outI[0][0], 0);
});

test("SkeletalMesh: random triangles (section pick, sqrt barycentrics, deterministic RandInfo)", () => {
  const { di } = skelDI();
  const n = 4000;
  let c = run(di, "RandomTriCoord", [int(0), int(0), int(0), int(-1)], 4, n);
  let t1 = 0;
  for (let i = 0; i < n; i++) {
    const b = outs(c, 1, 3, i);
    near(b[0] + b[1] + b[2], 1, 1e-5);
    assert.ok(b.every((x) => x >= 0));
    t1 += c.outI[0][i];
  }
  near(t1 / n, 0.5, 0.05, "sections picked uniformly");
  // deterministic: Seed3 != -1 reproduces with fresh counters
  const a = run(di, "RandomTriangle", [int(0), int(11), int(22), int(33)], 4, 8, { random: new RandomStream(1) });
  const b = run(di, "RandomTriangle", [int(0), int(11), int(22), int(33)], 4, 8, { random: new RandomStream(2) });
  assert.deepEqual(Array.from(a.outF[1]), Array.from(b.outF[1]));
  // bones
  c = run(di, "RandomBone", [int(0), int(0), int(0), int(-1)], 1, 1000);
  assert.ok(Array.from(c.outI[0]).every((x) => x === 0 || x === 1));
});

// GPU: decode the bound buffers exactly as the cooked HLSL does (transcribed from shaders/asm/37A19C08….asm, the
// "unlimited bone influence" path, EnabledFeatures bit 2) and compare with the CPU result.
function recordBind() {
  const consts = {}, res = {};
  return {
    consts, res,
    setConst(f, v) { consts[f.name] = v; },
    setResource(f, r) { res[f.name] = r; },
  };
}
const SKEL_FIELDS = ["MeshIndexBuffer", "MeshVertexBuffer", "MeshSkinWeightBuffer", "MeshSkinWeightLookupBuffer", "MeshCurrBonesBuffer", "MeshPrevBonesBuffer",
  "MeshCurrSamplingBonesBuffer", "MeshPrevSamplingBonesBuffer", "MeshTangentBuffer", "MeshTexCoordBuffer", "MeshColorBuffer", "MeshTriangleSamplerProbAliasBuffer",
  "MeshTriangleMatricesOffsetBuffer", "MeshTriangleCount", "MeshVertexCount", "MeshWeightStride", "MeshSkinWeightIndexSize", "MeshNumTexCoord", "MeshNumWeights",
  "NumBones", "NumFilteredBones", "NumUnfilteredBones", "RandomMaxBone", "ExcludeBoneIndex", "FilteredAndUnfilteredBones", "NumFilteredSockets", "FilteredSocketBoneOffset",
  "InstanceTransform", "InstancePrevTransform", "InstanceRotation", "InstancePrevRotation", "InstanceInvDeltaTime", "EnabledFeatures"];
const abiOf = (names) => ({ class: "x", symbol: "S", fields: names.map((name) => ({ name, bound: true, kind: /Buffer|Bones$/.test(name) && !/^Num|Offset$|Index$/.test(name) ? "R" : "P", reg: "t", base: 0 })) });

test("SkeletalMesh GPU: buffers decode (HLSL transcription) to the CPU skinning", () => {
  const { di } = skelDI({ FilteredSockets: ["FX_tip"] });
  const b = recordBind();
  di.gpu(abiOf(SKEL_FIELDS), b, { tickCounter: 2, deltaTime: 0.1 });
  assert.equal(di.unsupported.length, 0, di.unsupported.join());
  const C = b.consts, R = b.res;
  assert.equal(C.EnabledFeatures[0] & 4, 4);
  const skinGPU = (v, bones) => {
    const lk = R.MeshSkinWeightLookupBuffer.data[v], cnt = lk & 255, off = lk >>> 8, isz = C.MeshSkinWeightIndexSize[0];
    const w = R.MeshSkinWeightBuffer.data, rows = bones.data, mo = R.MeshTriangleMatricesOffsetBuffer.data[v];
    const m = new Float64Array(12);
    for (let k = 0; k < cnt; k++) {
      let bi = w[off + isz * k];
      if (isz > 1) bi |= w[off + isz * k + 1] << 8;
      const wt = w[off + isz * cnt + k] / 255;
      for (let q = 0; q < 12; q++) m[q] += rows[(mo + bi) * 12 + q] * wt;
    }
    const p = R.MeshVertexBuffer.data, x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    return [0, 1, 2].map((r) => m[r * 4] * x + m[r * 4 + 1] * y + m[r * 4 + 2] * z + m[r * 4 + 3]);
  };
  const idx = R.MeshIndexBuffer.data;
  const v3 = skinGPU(idx[4], R.MeshCurrBonesBuffer);
  near3(v3, [20, 0, 130]);
  near3(skinGPU(idx[4], R.MeshPrevBonesBuffer), [0, 0, 150]);
  // InstanceTransform rows: p * M
  const M = C.InstanceTransform, v2 = skinGPU(idx[2], R.MeshCurrBonesBuffer);
  near3([0, 1, 2].map((c) => v2[0] * M[c] + v2[1] * M[4 + c] + v2[2] * M[8 + c] + M[12 + c]), [1000, 2100, 100]);
  near(C.InstanceInvDeltaTime[0], 10);
  // sampling bones: socket at FilteredSocketBoneOffset, 3 float4 each: pos, quat, (scale, parent)
  const sb = R.MeshCurrSamplingBonesBuffer.data, so = C.FilteredSocketBoneOffset[0];
  assert.equal(so, 2);
  near3(Array.from(sb.subarray(so * 12, so * 12 + 3)), [50, 0, 100]);
  near3(Array.from(sb.subarray(so * 12 + 4, so * 12 + 8)), qY90);
  assert.equal(sb[1 * 12 + 11], 0); // parent of b1
  // tangents: [2v] = TangentX, [2v+1] = TangentZ
  near3(Array.from(R.MeshTangentBuffer.data.subarray(8 * 2 + 4, 8 * 2 + 8)), [0, 0, 1, 1]);
  // colour: FColor memory order B, G, R, A (HLSL swizzles .bgra)
  assert.deepEqual(Array.from(R.MeshColorBuffer.data.subarray(12, 16)), [153, 102, 51, 204]);
  // prob/alias: [2t] = asuint(prob)
  assert.equal(R.MeshTriangleSamplerProbAliasBuffer.format, "uint");
  assert.equal(C.MeshTriangleCount[0], 2);
  assert.equal(C.MeshNumWeights[0], 2);
});

// ------------------------------------------------------------------------------------------------
// Static mesh: one quad (2 triangles, two sections), owner at (100,0,0) yaw 90

function quadAsset() {
  return {
    positions: Float32Array.of(0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1),
    sections: [{ firstIndex: 0, numTriangles: 1 }, { firstIndex: 3, numTriangles: 1 }],
    bones: [],
  };
}

test("StaticMesh: GetTriangleWS through the system owner, RandomTriangle sections", () => {
  const world = createTestWorld({ staticMesh: { asset: quadAsset() } });
  const sys = { key: "/Game/T", ownerUE: { position: [100, 0, 0], rotation: qZ90, scale: [1, 1, 1] } };
  const di = WorldDataInterfaces.NiagaraDataInterfaceStaticMesh.create({ name: "SM", props: { DefaultMesh: { path: "/Game/M/SM_quad" } } }, { system: sys, world });
  di.tick({ tickCounter: 1, deltaTime: 0.1 });
  assert.deepEqual(world.calls[0], ["staticMesh", "/Game/M/SM_quad"]);
  const c = run(di, "GetTriangleWS", [int(0), int(0), 0, 1, 0], 15);
  near3(outs(c, 0, 3), [100, 100, 0]); // (100,0,0) yawed -> (0,100,0) + (100,0,0)
  near3(outs(c, 3, 3), [0, 0, 0]);
  near3(outs(c, 6, 3), [0, 0, 1]);
  const r = run(di, "RandomTriangle", [int(0), int(0), int(0), int(-1)], 4, 2000);
  const ones = Array.from(r.outI[0]).filter((t) => t === 1).length;
  near(ones / 2000, 0.5, 0.05);
  const b = recordBind();
  di.gpu(abiOf(["P0", "P1", "P3", "P9", "P11", "P19", "P20", "MeshIndexBuffer", "MeshVertexBuffer", "MeshTangentBuffer", "MeshColorBuffer", "MeshSectionBuffer", "MeshTriangleBuffer"]), b, null);
  assert.equal(di.unsupported.length, 0);
  assert.deepEqual(Array.from(b.consts.P0), [2, 2, 0]);
  assert.equal(b.consts.P11[0], 2);
  assert.deepEqual(Array.from(b.res.MeshTriangleBuffer.data.subarray(4, 6)), [1, 1]); // section 1: first tri 1, 1 tri
  near(b.consts.P19[12], 100);
});

test("StaticMesh: glb loader converts the exported axes back to UE", () => {
  const glb = "C:/Users/11111/project/3a_games/wukong-all/extract/artifacts/vfx2/meshes/glb/SM_fazhen.glb";
  if (!existsSync(glb)) return console.log("      (skipped: no exported meshes)");
  const a = staticMeshAssetFromGlb(readFileSync(glb));
  assert.equal(a.indices.length / 3, 7182);
  assert.equal(a.positions.length / 3, 9213);
  // boundsUE origin (-14.61, -0.175, 1.587) extent (15.481, 218.115, 211.231)
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < a.positions.length; i++) { lo[i % 3] = Math.min(lo[i % 3], a.positions[i]); hi[i % 3] = Math.max(hi[i % 3], a.positions[i]); }
  near3(lo.map((l, i) => (l + hi[i]) / 2), [-14.61, -0.175, 1.587], 0.5);
  near3(hi.map((h, i) => (h - lo[i]) / 2), [15.481, 218.115, 211.231], 0.5);
});

// ------------------------------------------------------------------------------------------------
// Collision

function groundTriangles(z = 0, size = 1000) {
  return { positions: Float32Array.of(-size, -size, z, size, -size, z, size, size, z, -size, size, z), indices: Uint32Array.of(0, 1, 2, 0, 2, 3) };
}

test("BVH: ray hits and signed distance on a closed box", () => {
  // axis box [-50,50]^3, outward winding
  const P = [], I = [];
  const quad = (a, b, c, d) => { const o = P.length / 3; P.push(...a, ...b, ...c, ...d); I.push(o, o + 1, o + 2, o, o + 2, o + 3); };
  const s = 50;
  quad([-s, -s, s], [s, -s, s], [s, s, s], [-s, s, s]); // +Z, ccw seen from +Z
  quad([-s, s, -s], [s, s, -s], [s, -s, -s], [-s, -s, -s]);
  quad([s, -s, -s], [s, s, -s], [s, s, s], [s, -s, s]);
  quad([-s, -s, s], [-s, s, s], [-s, s, -s], [-s, -s, -s]);
  quad([-s, s, -s], [-s, s, s], [s, s, s], [s, s, -s]);
  quad([s, -s, -s], [s, -s, s], [-s, -s, s], [-s, -s, -s]);
  const bvh = new TriangleBvh(Float32Array.from(P), Uint32Array.from(I), { flipWinding: false });
  const h = bvh.raycast(0, 0, 500, 0, 0, -1, 1000);
  near(h.t, 450); near3(h.normal, [0, 0, 1]);
  near(bvh.signedDistance(0, 0, 80), 30);
  near(bvh.signedDistance(10, 0, 0), -40);
  near(bvh.signedDistance(80, 80, 0), Math.hypot(30, 30)); // nearest feature = edge
  near(bvh.signedDistance(80, 80, 80), Math.hypot(30, 30, 30)); // vertex
});

test("CollisionQuery: sync and async CPU queries via world.raycastUE", () => {
  const world = createTestWorld({ triangles: groundTriangles(10) });
  const di = WorldDataInterfaces.NiagaraDataInterfaceCollisionQuery.create({ name: "Collision" }, { system: {}, world });
  di.tick({ tickCounter: 1 });
  let c = run(di, "PerformCollisionQuerySyncCPU", [int(0), 5, 6, 100, 5, 6, -100, int(0), int(0)], 11);
  assert.equal(c.outI[0][0], -1);
  near3(outs(c, 2, 3), [5, 6, 10]);
  near3(outs(c, 5, 3), [0, 0, 1]);
  near(c.outF[8][0], 0.7);
  c = run(di, "PerformCollisionQuerySyncCPU", [int(0), 5, 6, 100, 5, 6, -100, int(0), int(-1)], 11); // SkipTrace
  assert.equal(c.outI[0][0], 0);
  // async: result of tick N visible at tick N+1 under the returned ID
  c = run(di, "PerformCollisionQueryAsyncCPU", [int(0), int(0), 1, 2, 50, 1, 2, -50, int(0), int(0)], 12);
  const id = c.outI[0][0];
  assert.equal(id, 1);
  assert.equal(c.outI[1][0], 0);
  di.tick({ tickCounter: 2 });
  c = run(di, "PerformCollisionQueryAsyncCPU", [int(0), int(id), 1, 2, 50, 1, 2, -50, int(0), int(-1)], 12);
  assert.equal(c.outI[1][0], -1);
  near3(outs(c, 3, 3), [1, 2, 10]);
  assert.equal(c.outI[0][0], 0);
});

test("GDF: pages, page table and atlas reproduce the SDF (shader lookup port)", () => {
  // analytic SDF: plane z = 37 plus a sphere r=300 at (400, 0, 600)
  const sdf = { signedDistance: (x, y, z, m) => Math.min(z - 37, Math.hypot(x - 400, y, z - 600) - 300) };
  const gdf = new GlobalDistanceField({ numClipmaps: 2, firstExtent: 2500, center: [0, 0, 0] }).build(sdf);
  assert.ok(gdf.pages.length > 0);
  const p = gdf.shaderParameters();
  assert.equal(p.GlobalDistanceFieldClipmapSizeInPages[0], 16);
  near(p.GlobalVolumeTexelSize[0], 1 / 128);
  assert.ok(p.MaxGlobalDFAOConeDistance[0] > 0);
  // clipmap 0: influence = 8/128 * 2500 = 156.25; quantisation step 2*156.25/255 = 1.23, plus trilinear error near the sphere
  let maxErr = 0;
  for (const q of [[0, 0, 100], [100, 200, 0], [-700, 300, 80], [400, 0, 950], [400, 280, 600], [1200, -900, 20]]) {
    const exact = sdf.signedDistance(...q);
    const s = gdf.sample(...q);
    if (Math.abs(exact) < 150) { assert.equal(s.clipmap, 0, `clipmap for ${q}`); maxErr = Math.max(maxErr, Math.abs(s.distance - exact)); }
  }
  assert.ok(maxErr < 6, `max error ${maxErr}`);
  // far from surfaces: no page in clipmap 0 -> clipmap 1 or the last influence range
  const far = gdf.sample(0, 0, 2000);
  assert.ok(far.clipmap !== 0);
  // serialisation round trip
  const g2 = loadGdf(gdf.serialize());
  assert.deepEqual(g2.sample(100, 200, 0), gdf.sample(100, 200, 0));
});

test("GDF: CollisionQuery GPU binds atlas, page table, parameters and the View sampler", () => {
  const sdf = { signedDistance: (x, y, z) => z };
  const gdf = new GlobalDistanceField({ numClipmaps: 1 }).build(sdf);
  const world = createTestWorld({ gdf });
  const di = WorldDataInterfaces.NiagaraDataInterfaceCollisionQuery.create({ name: "C" }, { system: {}, world });
  const b = recordBind();
  b.shader = { resourceTable: [{ reg: "s", slot: 0, uniformBuffer: "View", resourceIndex: 41, name: "View.Resource[41]" }] };
  const fields = ["GlobalDistanceFieldPageAtlasTexture", "GlobalDistanceFieldPageTableTexture", "GlobalVolumeCenterAndExtent", "GlobalVolumeWorldToUVAddAndMul",
    "GlobalDistanceFieldClipmapSizeInPages", "GlobalDistanceFieldInvPageAtlasSize", "GlobalVolumeTexelSize", "MaxGlobalDFAOConeDistance", "NumGlobalSDFClipmaps", "SystemLWCTile"];
  di.gpu({ fields: fields.map((name) => ({ name, bound: true, kind: /Texture$/.test(name) ? "R" : "P", reg: "t", base: 0 })) }, b, { tickCounter: 1 });
  assert.equal(di.unsupported.length, 0);
  assert.equal(b.res.GlobalDistanceFieldPageTableTexture.depth, 16);
  assert.equal(b.res["View.Resource[41]"].address, "clamp");
  // UV transform: centre maps to 0.5
  const uv = b.consts.GlobalVolumeWorldToUVAddAndMul;
  near(0 * uv[3] + uv[0], 0.5, 1e-6);
});

test("Depth collisions: device Z / GBufferA packing and the shader's depth reconstruction", () => {
  const W = 2, H = 1, nearCm = 10;
  const depth = [500, 2000];
  const st = { width: W, height: H, deviceZ: Float32Array.from(depth.map((d) => deviceZFromSceneDepth(d, nearCm))), worldNormal: Float32Array.of(0, 0, 1, 1, 0, 0) };
  const world = createTestWorld({ sceneTextures: st });
  const shader = { resourceTable: [
    { reg: "t", slot: 0, uniformBuffer: "SceneTexturesStruct", name: "SceneTexturesStruct.SceneDepthTexture" },
    { reg: "t", slot: 1, uniformBuffer: "SceneTexturesStruct", name: "SceneTexturesStruct.GBufferATexture" },
    { reg: "s", slot: 0, uniformBuffer: "SceneTexturesStruct", name: "SceneTexturesStruct.PointClampSampler" },
  ] };
  const b = recordBind();
  assert.deepEqual(bindWorldResourceTable(shader, b, world, { tickCounter: 3 }), []);
  // ConvertFromDeviceZ with InvDeviceZToWorldZTransform = (0, 0, 1/near, 0): d*0 + 0 + 1/(d/near - 0)
  const dz = b.res["SceneTexturesStruct.SceneDepthTexture"].mips[0];
  depth.forEach((d, i) => near(1 / (dz[i] * (1 / nearCm)), d, 1e-3));
  const ga = b.res["SceneTexturesStruct.GBufferATexture"].mips[0];
  near3(Array.from(ga.subarray(4, 7)).map((x) => x * 2 - 1), [1, 0, 0]);
  assert.equal(b.res["SceneTexturesStruct.PointClampSampler"].filter, "point");
});

test("AsyncGpuTrace: requests of one dispatch are traced at the next tick", () => {
  const world = createTestWorld({ triangles: groundTriangles(0) });
  const di = WorldDataInterfaces.NiagaraDataInterfaceAsyncGpuTrace.create({ name: "T", props: {} }, { system: {}, emitter: { capacity: 10 }, world });
  const b = recordBind();
  di.gpu({ fields: ["RayRequests", "IntersectionResults", "RayTraceCounts", "MaxRayTraceCount", "RayRequestsOffset", "IntersectionResultsOffset", "RayTraceCountsOffset", "SystemLWCTile"].map((name) => ({ name, bound: true, kind: /Requests$|Results$|Counts$/.test(name) ? "R" : "P" })) }, b);
  assert.equal(di.unsupported.length, 0);
  // what a shader thread writes: origin (3,4,100), TFar 500, direction (0,0,-1)
  const req = new DataView(b.res.RayRequests.data);
  [3, 4, 100, 500, 0, 0, -1].forEach((v, k) => req.setFloat32(k * 4, v, true));
  b.res.RayTraceCounts.data[0] = 1;
  di.tick({ tickCounter: 2 });
  const r = new DataView(b.res.IntersectionResults.data);
  near3([0, 4, 8].map((o) => r.getFloat32(o, true)), [3, 4, 0]);
  near(r.getFloat32(12, true), 100);
  near3([16, 20, 24].map((o) => r.getFloat32(o, true)), [0, 0, 1]);
  assert.equal(b.res.RayTraceCounts.data[0], 0);
});

test("three.js matrix conversion: (X, Z, Y)/100 conjugation", () => {
  // three translation (1, 2, 3) m -> UE (100, 300, 200) cm; rotation 90° about three +Y (up) = about UE +Z
  const c = Math.cos(Math.PI / 2), s = Math.sin(Math.PI / 2);
  const e = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 1, 2, 3, 1]; // column-major rotY(90) + translation
  const m = threeMatrixToUE(e);
  near3([m[12], m[13], m[14]], [100, 300, 200]);
  // three: +X -> -Z(three) = -Y(UE)... check by mapping a point: three (1,0,0) -> rotY -> (0,0,-1) -> UE (0,-100,0)
  near3([100 * m[0], 100 * m[1], 100 * m[2]], [0, -100, 0]);
});

// ------------------------------------------------------------------------------------------------
// Cooked shaders (optional): a GPU emitter whose spawn samples the skinned mesh surface (shader 37A19C08…: triangle
// alias sampling, unlimited-influence skinning, InstanceTransform) must place new particles on the test character,
// a 12-sided cylinder of radius 25 (faces at 24.15 .. 25 cm from the axis).
const VFX2 = "C:/Users/11111/project/3a_games/wukong-all/extract/artifacts/vfx2";
const NIAGARA_WORLD = new URL("../packages/action-3d/niagara/NiagaraWorld.js", import.meta.url);
if (existsSync(`${VFX2}/raw/index.json`) && existsSync(NIAGARA_WORLD)) {
  const { NiagaraWorld } = await import(NIAGARA_WORLD.href);
  const { NiagaraLibrary, diskFetch } = await import(new URL("../packages/action-3d/niagara/NiagaraLibrary.js", import.meta.url).href);
  const { testCharacterSource } = await import(new URL("../packages/action-3d/niagara/di/WorldAdapter.js", import.meta.url).href);
  const library = new NiagaraLibrary({ fetch: diskFetch(VFX2) });
  const proto = testCharacterSource(null).asset;
  const asset = { ...proto, colors: Uint8Array.from(proto.colors, (v, i) => (i % 4 === 3 ? 255 : 0)) }; // module keeps G <= 0.5
  const adapter = createTestWorld({ skeletalMesh: (ref) => Object.assign(testCharacterSource(ref.owner), { asset }) });
  const key = "/Game/00Main/VFX/Characters/HFM/HFM_Hu_Stone/Niagara/pv2023/NG_HuStone_Rock_Hand_l_2023";
  const sysAsset = await library.loadSystem(key).catch(() => null);
  if (sysAsset) test("cooked GPU skeletal sampling lands on the skinned surface", () => {
    const world = new NiagaraWorld({ library, dataInterfaces: WorldDataInterfaces, worldAdapter: adapter, resourceTableBinder: bindWorldResourceTable, seed: 1 });
    const sys = world.spawnSync(sysAsset, { seed: 1, autoRelease: false });
    const camera = { positionUE: [-800, 0, 250], forwardUE: [1, 0, -0.2], upUE: [0, 0, 1], fovDeg: 60, aspect: 16 / 9, near: 10, far: 1e6, viewportSize: [1280, 720] };
    for (let t = 0; t < 20; t++) world.tick(1 / 60, { camera });
    const e = sys.emitters.find((x) => x && x.name === "smoke001");
    assert.ok(e && e.data.count > 0, "smoke001 alive");
    const v = (n) => e.layout.find((x) => x.name === n);
    const P = v("Position"), A = v("Age");
    let young = 0;
    for (let i = 0; i < e.data.count; i++) {
      if (e.data.floatComponents[A.floatStart][i] > 1.5 / 60) continue;
      young++;
      const r = Math.hypot(e.data.floatComponents[P.floatStart][i], e.data.floatComponents[P.floatStart + 1][i]);
      assert.ok(r > 24.0 && r < 25.05, `radius ${r}`);
    }
    assert.ok(young > 0);
    sys.dispose();
    world.dispose();
  });
}

console.log(`\n${passed} passed`);
