// WorldSkeletalMesh.js — UNiagaraDataInterfaceSkeletalMesh (UE5.0) for the browser Niagara emulator.
//
// CPU: every VectorVM external function that occurs in the B1 data (see WorldDIs.js coverage table).
// GPU: the FNiagaraDataInterfaceParametersCS_SkeletalMesh fields, with buffer layouts recovered from the
//      SM5 disassembly (e.g. shaders/asm/37A19C08….asm, 2914674D….asm, F50012A4….asm, C7E3ABA3….asm):
//   MeshIndexBuffer            Buffer<uint>   index per triangle corner
//   MeshVertexBuffer           Buffer<float>  bind-pose position, 3 floats per vertex (component space, cm)
//   MeshTangentBuffer          Buffer<float4> 2 per vertex: [2v] = TangentX.xyz, [2v+1] = TangentZ.xyzw (w = binormal sign)
//   MeshTexCoordBuffer         Buffer<float2> [v * MeshNumTexCoord + uvSet]
//   MeshColorBuffer            Buffer<float4> R8G8B8A8_UNORM view of FColor memory = (B, G, R, A); the HLSL swizzles .bgra
//   MeshTriangleSamplerProbAliasBuffer Buffer<uint> [2t] = asuint(prob), [2t+1] = alias  (EnabledFeatures bit 0)
//   MeshSkinWeightLookupBuffer Buffer<uint>   per vertex (byteOffset << 8) | numInfluences   (EnabledFeatures bit 2,
//                                             "unlimited bone influences"; this emulator always uses this path)
//   MeshSkinWeightBuffer       Buffer<uint>   R8_UINT bytes: numInfluences bone indices of MeshSkinWeightIndexSize
//                                             bytes (little endian), then numInfluences weights (unorm8, sum 255)
//   MeshTriangleMatricesOffsetBuffer Buffer<uint> per VERTEX: first bone-matrix row block (0: one global bone map)
//   MeshCurr/PrevBonesBuffer   Buffer<float4> 3 per bone: rows of the 3x4 column-vector RefToLocal matrix
//   MeshCurr/PrevSamplingBonesBuffer Buffer<float4> 3 per bone then per filtered socket (from FilteredSocketBoneOffset):
//                                             [pos.xyz, 0], [rotation quat], [scale.xyz, parent bone index]
//   FilteredAndUnfilteredBones Buffer<uint>   filtered bones, then the unfiltered ones
//   EnabledFeatures            bit 0 = area-weighted triangle sampling (prob/alias), bit 2 = unlimited influences
// The WS functions transform with InstanceTransform (component-to-world FMatrix rows), rotations with InstanceRotation
// (quat, q_ws = InstanceRotation ⊗ q_cs), velocity = (curr - prev) * InstanceInvDeltaTime.
//
// World adapter: world.skeletalMesh(ref) -> SkeletalMeshSource (format in WorldAdapter.js).

import {
  RandomHelper, aliasSample, buildAliasTable, composeTransforms, floatBits, identityMatrix, mulMatrix,
  quatMul, quatRotate, quatSlerp, randomBarycentric, transformToMatrix, triangleArea, IDENTITY_TRANSFORM,
} from "./WorldMath.js";
import { setConstField, setResourceField, uintBuffer, floatBuffer, emptyBuffer } from "./WorldGpu.js";

const NIAGARA_TRUE = -1;

// ------------------------------------------------------------------------------------------------
// Static mesh data (normalised once per asset)

const prepared = new WeakMap();

/** Normalise a SkeletalMeshAsset (WorldAdapter.js) into the arrays both CPU and GPU paths use. */
export function prepareSkeletalMesh(asset) {
  let d = prepared.get(asset);
  if (d) return d;
  const positions = Float32Array.from(asset.positions);
  const V = positions.length / 3;
  const indices = Uint32Array.from(asset.indices);
  const T = Math.floor(indices.length / 3);
  const { tangentX, tangentZ } = tangentFrames(asset, positions, indices, V, T);
  const uvs = (asset.uvs || []).map((u) => Float32Array.from(u));
  const colors = asset.colors ? Uint8Array.from(asset.colors) : null;
  const bones = asset.bones || [];
  const B = bones.length;
  const parents = Int32Array.from(bones.map((b) => (b.parent == null ? -1 : b.parent)));
  const boneByName = new Map(bones.map((b, i) => [b.name, i]));
  // Skin weights: quantised to unorm8 summing to 255 like the cooked FSkinWeightVertexBuffer.
  const K = B > 0 && asset.skinIndices ? asset.influences || 4 : 0;
  const bIdx = new Uint16Array(V * K);
  const bW = new Uint8Array(V * K);
  for (let v = 0; v < V && K; v++) {
    let sum = 0;
    for (let k = 0; k < K; k++) sum += +asset.skinWeights[v * K + k];
    let acc = 0, best = 0;
    for (let k = 0; k < K; k++) {
      bIdx[v * K + k] = Math.min(asset.skinIndices[v * K + k], B - 1);
      const w = sum > 0 ? Math.round((asset.skinWeights[v * K + k] / sum) * 255) : k === 0 ? 255 : 0;
      bW[v * K + k] = w;
      acc += w;
      if (w > bW[v * K + best]) best = k;
    }
    bW[v * K + best] += 255 - acc; // UE keeps the sum at exactly 255
  }
  const invBind = new Float64Array(16 * B);
  if (asset.invBindMatrices) invBind.set(asset.invBindMatrices);
  else for (let b = 0; b < B; b++) identityMatrix(invBind.subarray(b * 16, b * 16 + 16));
  const sections = (asset.sections && asset.sections.length ? asset.sections : [{ firstIndex: 0, numTriangles: T }]).map((s) => ({
    firstTriangle: Math.floor(s.firstIndex / 3),
    numTriangles: s.numTriangles,
  }));
  const areas = new Float32Array(T);
  for (let t = 0; t < T; t++) areas[t] = triangleArea(positions, indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]);
  const sockets = (asset.sockets || []).map((s) => ({
    name: s.name,
    bone: typeof s.bone === "number" ? s.bone : boneByName.has(s.bone) ? boneByName.get(s.bone) : -1,
    local: { translation: s.translation || [0, 0, 0], rotation: s.rotation || [0, 0, 0, 1], scale: s.scale || [1, 1, 1] },
  }));
  const regions = new Map(Object.entries(asset.samplingRegions || {}).map(([k, v]) => [k, Int32Array.from(v)]));
  d = {
    asset, V, T, positions, indices, tangentX, tangentZ, uvs, colors, B, parents, boneByName, boneNames: bones.map((b) => b.name),
    K, bIdx, bW, invBind, sections, areas, sockets, socketByName: new Map(sockets.map((s, i) => [s.name, i])), regions,
    uniformSampling: !!asset.uniformSampling, wholeAlias: null, gpu: null,
  };
  prepared.set(asset, d);
  return d;
}

function tangentFrames(asset, p, idx, V, T) {
  if (asset.tangentZ && asset.tangentX) return { tangentX: Float32Array.from(asset.tangentX), tangentZ: Float32Array.from(asset.tangentZ) };
  const n = new Float32Array(V * 3);
  if (asset.normals) n.set(asset.normals);
  else {
    for (let t = 0; t < T; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
      const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
      // UE is left-handed: the cooked winding gives the outward normal as (v x u) [INFERENCE: only used when the asset has no normals]
      const cx = vy * uz - vz * uy, cy = vz * ux - vx * uz, cz = vx * uy - vy * ux;
      for (const q of [a, b, c]) { n[q * 3] += cx; n[q * 3 + 1] += cy; n[q * 3 + 2] += cz; }
    }
  }
  const tx = new Float32Array(V * 3), tz = new Float32Array(V * 4);
  for (let v = 0; v < V; v++) {
    let x = n[v * 3], y = n[v * 3 + 1], z = n[v * 3 + 2];
    const l = Math.hypot(x, y, z) || 1;
    x /= l; y /= l; z /= l;
    tz[v * 4] = x; tz[v * 4 + 1] = y; tz[v * 4 + 2] = z; tz[v * 4 + 3] = 1;
    // any unit vector orthogonal to N
    let ax = Math.abs(x) < 0.9 ? 1 : 0, ay = ax ? 0 : 1;
    let tX = ax - x * (ax * x + ay * y), tY = ay - y * (ax * x + ay * y), tZ = -z * (ax * x + ay * y);
    const tl = Math.hypot(tX, tY, tZ) || 1;
    tx[v * 3] = tX / tl; tx[v * 3 + 1] = tY / tl; tx[v * 3 + 2] = tZ / tl;
  }
  return { tangentX: tx, tangentZ: tz };
}

// ------------------------------------------------------------------------------------------------
// Dynamic state per source (shared by every DI instance reading the same source in the same tick)

const states = new WeakMap();

function f32(n) { return new Float32Array(n); }

class PoseState {
  constructor(source) {
    this.source = source;
    this.tick = null;
    this.d = prepareSkeletalMesh(source.asset);
    const B = this.d.B;
    this.curr = { xform: { ...IDENTITY_TRANSFORM }, matrix: identityMatrix(), pose: f32(10 * B), skin: f32(12 * B) };
    this.prev = { xform: { ...IDENTITY_TRANSFORM }, matrix: identityMatrix(), pose: f32(10 * B), skin: f32(12 * B) };
    this.deltaTime = 1 / 60;
    this.valid = false;
  }
  update(frame) {
    const key = frame ? frame.tickCounter : null;
    if (this.valid && key !== null && key === this.tick) return;
    if (this.source.update) this.source.update(frame);
    const first = !this.valid;
    const c = this.curr, p = this.prev;
    if (!first) { [this.prev, this.curr] = [c, p]; }
    const cur = this.curr;
    const t = this.source.componentTransform || IDENTITY_TRANSFORM;
    cur.xform = { translation: [...t.translation], rotation: [...t.rotation], scale: [...t.scale] };
    transformToMatrix(cur.xform, cur.matrix);
    const B = this.d.B;
    if (this.source.bonePose && B) cur.pose.set(this.source.bonePose.subarray ? this.source.bonePose.subarray(0, 10 * B) : this.source.bonePose.slice(0, 10 * B));
    else for (let b = 0; b < B; b++) cur.pose.set([0, 0, 0, 0, 0, 0, 1, 1, 1, 1], b * 10);
    computeSkinMatrices(this.d, cur.pose, cur.skin);
    if (first) {
      this.prev.xform = cur.xform; this.prev.matrix.set(cur.matrix); this.prev.pose.set(cur.pose); this.prev.skin.set(cur.skin);
    }
    this.deltaTime = frame && frame.deltaTime > 0 ? frame.deltaTime : this.deltaTime;
    this.tick = key;
    this.valid = true;
    this.gpuTick = null;
  }
}

function poseState(source) {
  let s = states.get(source);
  if (!s) { s = new PoseState(source); states.set(source, s); }
  return s;
}

const _m = new Float64Array(16), _bm = new Float64Array(16), _k = new Float64Array(16);
/** RefToLocal_b = InvRefPose_b * BoneComponentSpace_b, stored as 3 rows of the column-vector 3x4 (GPU layout). */
export function computeSkinMatrices(d, pose, out) {
  for (let b = 0; b < d.B; b++) {
    const o = b * 10;
    transformToMatrix({ translation: [pose[o], pose[o + 1], pose[o + 2]], rotation: [pose[o + 3], pose[o + 4], pose[o + 5], pose[o + 6]], scale: [pose[o + 7], pose[o + 8], pose[o + 9]] }, _bm);
    mulMatrix(d.invBind.subarray(b * 16, b * 16 + 16), _bm, _k);
    for (let r = 0; r < 3; r++) {
      out[b * 12 + r * 4] = _k[r];
      out[b * 12 + r * 4 + 1] = _k[4 + r];
      out[b * 12 + r * 4 + 2] = _k[8 + r];
      out[b * 12 + r * 4 + 3] = _k[12 + r];
    }
  }
  return out;
}

function boneTransform(pose, b) {
  const o = b * 10;
  return { translation: [pose[o], pose[o + 1], pose[o + 2]], rotation: [pose[o + 3], pose[o + 4], pose[o + 5], pose[o + 6]], scale: [pose[o + 7], pose[o + 8], pose[o + 9]] };
}

// ------------------------------------------------------------------------------------------------
// Skinning (same arithmetic as the HLSL: weighted sum of matrices, then transform)

const _acc = new Float64Array(12);
function blendMatrix(d, skin, v) {
  _acc.fill(0);
  const K = d.K;
  for (let k = 0; k < K; k++) {
    const w = d.bW[v * K + k];
    if (!w) continue;
    const s = w / 255, o = d.bIdx[v * K + k] * 12;
    for (let i = 0; i < 12; i++) _acc[i] += skin[o + i] * s;
  }
  return _acc;
}

/**
 * Skinned vertex data in component space. out: pos[3], tz[3] normal, b[3] binormal, t[3] tangent (GPU derivation:
 * B = cross(TZ, TX) * TZ.w, T' = cross(B, TZ) * TZ.w with TZ.w of the bind pose).
 */
function skinVertex(d, skin, v, out, skinned) {
  const p = d.positions, tx = d.tangentX, tz = d.tangentZ;
  const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
  let X0 = tx[v * 3], X1 = tx[v * 3 + 1], X2 = tx[v * 3 + 2];
  let Z0 = tz[v * 4], Z1 = tz[v * 4 + 1], Z2 = tz[v * 4 + 2];
  const w = tz[v * 4 + 3] < 0 ? -1 : 1;
  if (skinned && d.K) {
    const m = blendMatrix(d, skin, v);
    out[0] = m[0] * x + m[1] * y + m[2] * z + m[3];
    out[1] = m[4] * x + m[5] * y + m[6] * z + m[7];
    out[2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    const a0 = m[0] * X0 + m[1] * X1 + m[2] * X2, a1 = m[4] * X0 + m[5] * X1 + m[6] * X2, a2 = m[8] * X0 + m[9] * X1 + m[10] * X2;
    const b0 = m[0] * Z0 + m[1] * Z1 + m[2] * Z2, b1 = m[4] * Z0 + m[5] * Z1 + m[6] * Z2, b2 = m[8] * Z0 + m[9] * Z1 + m[10] * Z2;
    X0 = a0; X1 = a1; X2 = a2; Z0 = b0; Z1 = b1; Z2 = b2;
  } else {
    out[0] = x; out[1] = y; out[2] = z;
  }
  out[3] = Z0; out[4] = Z1; out[5] = Z2;
  const B0 = (Z1 * X2 - Z2 * X1) * w, B1 = (Z2 * X0 - Z0 * X2) * w, B2 = (Z0 * X1 - Z1 * X0) * w;
  out[6] = B0; out[7] = B1; out[8] = B2;
  out[9] = (B1 * Z2 - B2 * Z1) * w; out[10] = (B2 * Z0 - B0 * Z2) * w; out[11] = (B0 * Z1 - B1 * Z0) * w;
  return out;
}

const _v0 = new Float64Array(12), _v1 = new Float64Array(12), _v2 = new Float64Array(12);
/** Barycentric triangle data: out[0..11] = pos, normal, binormal, tangent (unnormalised). */
function triangleData(d, skin, tri, bx, by, bz, skinned, out) {
  const i0 = d.indices[tri * 3], i1 = d.indices[tri * 3 + 1], i2 = d.indices[tri * 3 + 2];
  skinVertex(d, skin, i0, _v0, skinned);
  skinVertex(d, skin, i1, _v1, skinned);
  skinVertex(d, skin, i2, _v2, skinned);
  for (let i = 0; i < 12; i++) out[i] = _v0[i] * bx + _v1[i] * by + _v2[i] * bz;
  return out;
}

function norm3(a, o) {
  const l = Math.hypot(a[o], a[o + 1], a[o + 2]);
  if (l > 0) { a[o] /= l; a[o + 1] /= l; a[o + 2] /= l; }
}

// ------------------------------------------------------------------------------------------------
// The DI

const DEFAULT_EXCLUDE_BONE = "root"; // UNiagaraDataInterfaceSkeletalMesh::ExcludeBoneName class default [INFERENCE]

export class SkeletalMeshDI {
  static create(def, scope) {
    return new SkeletalMeshDI(def, scope);
  }

  constructor(def, scope) {
    this.def = def || {};
    this.scope = scope || {};
    const props = this.def.props || {};
    this.props = props;
    this.parameterName = parameterNameOf(this.def, this.scope);
    this.ref = {
      kind: "SkeletalMesh",
      systemKey: scope.system && scope.system.key,
      emitter: scope.emitter ? scope.emitter.name : null,
      diName: this.def.name,
      parameterName: this.parameterName,
      sourceMode: String(props.SourceMode || "ENDISkeletalMesh_SourceMode::Default").replace(/^.*::/, ""),
      source: props.Source || null,
      owner: scope.system ? scope.system.ownerUE : null,
      def: this.def,
    };
    this.world = scope.world || {};
    this.source = undefined;
    this.userObject = scope.userObject;
    this.unsupported = [];
  }

  /** Resolve (lazily, once) the mesh source; returns PoseState or null. */
  state(frame) {
    if (this.source === undefined) {
      // a User DI object bound by the integrator (NiagaraWorld spawn({userObjects})) that is already a source wins
      const u = this.userObject;
      this.source = u && u.asset ? u : (this.world.skeletalMesh && this.world.skeletalMesh({ ...this.ref, userObject: u })) || null;
      this.filter = null;
      this.gpuDyn = null;
    }
    if (!this.source) return null;
    const st = poseState(this.source);
    if (!st.valid || frame) st.update(frame || null);
    if (!this.filter) this.filter = buildFilter(st.d, this.props, this.source);
    return st;
  }

  tick(frame) {
    this.frame = frame;
    this.state(frame);
  }

  cpu(fnInfo) {
    const impl = CPU[fnInfo.name];
    if (!impl) return null;
    return impl(this, fnInfo);
  }

  gpu(abiDI, bind, frame) {
    const st = this.state(frame);
    gpuBind(this, st, abiDI, bind, frame);
  }

  /** NiagaraWorld rebinds a User DI object (sys.setUserObject). */
  setUserObject(obj) {
    this.userObject = obj;
    this.source = undefined;
  }

  dispose() {
    this.source = null;
  }
}

function parameterNameOf(def, scope) {
  for (const n of [def.parameterName, scope.parameterName, def.vmName, def.name]) if (typeof n === "string" && n.startsWith("User.")) return n;
  return null;
}

/** Filtered / unfiltered bones, excluded bone, filtered sockets (UE FNDISkeletalMesh_InstanceData::Init). */
function buildFilter(d, props, source) {
  const filtered = [];
  for (const name of props.FilteredBones || []) {
    const b = d.boneByName.get(name);
    if (b !== undefined) filtered.push(b); // unknown names are skipped (UE logs a warning) [INFERENCE]
  }
  const inF = new Set(filtered);
  const unfiltered = [];
  for (let b = 0; b < d.B; b++) if (!inF.has(b)) unfiltered.push(b);
  const exclude = props.bExcludeBone ? (d.boneByName.has(props.ExcludeBoneName || DEFAULT_EXCLUDE_BONE) ? d.boneByName.get(props.ExcludeBoneName || DEFAULT_EXCLUDE_BONE) : -1) : -1;
  const socketNames = (source && source.filteredSocketsOverride) || props.FilteredSockets || [];
  const sockets = socketNames.map((name) => {
    const s = d.socketByName.get(name);
    if (s !== undefined) return { name, bone: d.sockets[s].bone, local: d.sockets[s].local };
    const b = d.boneByName.get(name);
    if (b !== undefined) return { name, bone: b, local: IDENTITY_TRANSFORM }; // a bone named like the socket [INFERENCE]
    return { name, bone: -1, local: IDENTITY_TRANSFORM };
  });
  const regions = (props.SamplingRegions || []).map((r) => d.regions.get(r)).filter(Boolean);
  let regionTris = null, regionAlias = null;
  if (regions.length) {
    const all = [];
    for (const r of regions) for (const t of r) all.push(t);
    regionTris = Int32Array.from(all);
    regionAlias = buildAliasTable(Array.from(regionTris, (t) => d.areas[t]));
  }
  return {
    filtered: Int32Array.from(filtered), unfiltered: Int32Array.from(unfiltered), exclude, sockets,
    socketOffset: d.B, regionTris, regionAlias, hasRegions: (props.SamplingRegions || []).length > 0,
  };
}

/** Component-space socket transforms of a pose. */
function socketTransform(d, pose, s) {
  if (s.bone < 0 || s.bone >= d.B) return IDENTITY_TRANSFORM;
  return composeTransforms(s.local, boneTransform(pose, s.bone));
}

// ------------------------------------------------------------------------------------------------
// CPU functions

function nI(call, j) { return call.inI[j]; }
function nF(call, j) { return call.inF[j]; }

function out(call, j) { return call.outF[j]; }
function outI(call, j) { return call.outI[j]; }

function withState(di) {
  return di.state(null);
}

const CPU = {
  GetFilteredBoneCount: (di) => (call) => {
    const st = withState(di), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) o[i] = st ? di.filter.filtered.length : 0;
  },
  GetFilteredBone: (di) => (call) => {
    const st = withState(di), idx = nI(call, 1), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) {
      const f = st && di.filter.filtered;
      o[i] = f && f.length ? f[clamp(idx[i], 0, f.length - 1)] : -1;
    }
  },
  GetUnfilteredBoneCount: (di) => (call) => {
    const st = withState(di), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) o[i] = st ? di.filter.unfiltered.length : 0;
  },
  GetUnfilteredBone: (di) => (call) => {
    const st = withState(di), idx = nI(call, 1), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) {
      const f = st && di.filter.unfiltered;
      o[i] = f && f.length ? f[clamp(idx[i], 0, f.length - 1)] : -1;
    }
  },
  GetBoneCount: (di) => (call) => {
    const st = withState(di), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) o[i] = st ? st.d.B : 0;
  },
  GetFilteredSocketCount: (di) => (call) => {
    const st = withState(di), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) o[i] = st ? di.filter.sockets.length : 0;
  },
  GetFilteredSocket: (di) => (call) => {
    const st = withState(di), idx = nI(call, 1), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) {
      const n = st ? di.filter.sockets.length : 0;
      o[i] = n ? di.filter.socketOffset + clamp(idx[i], 0, n - 1) : -1;
    }
  },
  GetFilteredSocketOrBoneCount: (di) => (call) => {
    const st = withState(di), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) o[i] = st ? di.filter.filtered.length + di.filter.sockets.length : 0;
  },
  GetFilteredSocketOrBone: (di) => (call) => {
    const st = withState(di), idx = nI(call, 1), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) o[i] = st ? socketOrBone(di.filter, idx[i]) : -1;
  },
  GetParentBone: (di) => (call) => {
    const st = withState(di), b = nI(call, 1), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) o[i] = st && b[i] >= 0 && b[i] < st.d.B ? st.d.parents[b[i]] : -1;
  },
  IsValidBone: (di) => (call) => {
    const st = withState(di), b = nI(call, 1), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) o[i] = st && b[i] >= 0 && b[i] < st.d.B ? NIAGARA_TRUE : 0;
  },
  RandomBone: (di) => (call) => {
    const st = withState(di), o = outI(call, 0), rh = new RandomHelper(call, nI(call, 1), nI(call, 2), nI(call, 3));
    for (let i = 0; i < call.n; i++) {
      if (!st || !st.d.B) { o[i] = -1; continue; }
      const ex = di.filter.exclude;
      const numValid = st.d.B - (ex >= 0 ? 2 : 1);
      const r = rh.at(i).randRange(0, numValid);
      o[i] = r !== ex ? r : r + 1;
    }
  },
  RandomFilteredBone: (di) => (call) => {
    const st = withState(di), o = outI(call, 0), rh = new RandomHelper(call, nI(call, 1), nI(call, 2), nI(call, 3));
    for (let i = 0; i < call.n; i++) {
      const f = st && di.filter.filtered;
      o[i] = f && f.length ? f[rh.at(i).randRange(0, f.length - 1)] : -1;
    }
  },
  RandomUnfilteredBone: (di) => (call) => {
    const st = withState(di), o = outI(call, 0), rh = new RandomHelper(call, nI(call, 1), nI(call, 2), nI(call, 3));
    for (let i = 0; i < call.n; i++) {
      const f = st && di.filter.unfiltered;
      o[i] = f && f.length ? f[rh.at(i).randRange(0, f.length - 1)] : -1;
    }
  },
  RandomFilteredSocket: (di) => (call) => {
    const st = withState(di), o = outI(call, 0), rh = new RandomHelper(call, nI(call, 1), nI(call, 2), nI(call, 3));
    for (let i = 0; i < call.n; i++) {
      const n = st ? di.filter.sockets.length : 0;
      o[i] = n ? di.filter.socketOffset + rh.at(i).randRange(0, n - 1) : -1;
    }
  },
  RandomFilteredSocketOrBone: (di) => (call) => {
    const st = withState(di), o = outI(call, 0), rh = new RandomHelper(call, nI(call, 1), nI(call, 2), nI(call, 3));
    for (let i = 0; i < call.n; i++) {
      const n = st ? di.filter.filtered.length + di.filter.sockets.length : 0;
      o[i] = n ? socketOrBone(di.filter, rh.at(i).randRange(0, n - 1)) : -1;
    }
  },
  GetSkinnedBoneData: (di) => boneData(di, false, false),
  GetSkinnedBoneDataWS: (di) => boneData(di, true, false),
  GetSkinnedBoneDataInterpolated: (di) => boneData(di, false, true),
  GetSkinnedBoneDataWSInterpolated: (di) => boneData(di, true, true),
  RandomTriCoord: (di) => randomTri(di, "auto"),
  RandomTriangle: (di) => randomTri(di, "whole"),
  RandomFilteredTriangle: (di) => randomTri(di, "filtered"),
  GetTriangleCount: (di) => (call) => {
    const st = withState(di), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) o[i] = st ? st.d.T : 0;
  },
  GetFilteredTriangleCount: (di) => (call) => {
    const st = withState(di), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) o[i] = st ? (di.filter.regionTris ? di.filter.regionTris.length : st.d.T) : 0;
  },
  IsValidTriCoord: (di) => (call) => {
    const st = withState(di), t = nI(call, 1), o = outI(call, 0);
    for (let i = 0; i < call.n; i++) o[i] = st && t[i] >= 0 && t[i] < st.d.T ? NIAGARA_TRUE : 0;
  },
  GetTriUV: (di) => (call) => {
    const st = withState(di), t = nI(call, 1), bx = nF(call, 2), by = nF(call, 3), bz = nF(call, 4), set = nI(call, 5);
    const ou = out(call, 0), ov = out(call, 1);
    for (let i = 0; i < call.n; i++) {
      if (!st || !st.d.T || !st.d.uvs.length) { ou[i] = ov[i] = 0; continue; }
      const d = st.d, tri = clamp(t[i], 0, d.T - 1), uv = d.uvs[clamp(set[i], 0, d.uvs.length - 1)];
      const a = d.indices[tri * 3], b = d.indices[tri * 3 + 1], c = d.indices[tri * 3 + 2];
      ou[i] = uv[a * 2] * bx[i] + uv[b * 2] * by[i] + uv[c * 2] * bz[i];
      ov[i] = uv[a * 2 + 1] * bx[i] + uv[b * 2 + 1] * by[i] + uv[c * 2 + 1] * bz[i];
    }
  },
  GetTriColor: (di) => (call) => {
    const st = withState(di), t = nI(call, 1), bx = nF(call, 2), by = nF(call, 3), bz = nF(call, 4);
    for (let i = 0; i < call.n; i++) {
      if (!st || !st.d.T || !st.d.colors) { for (let c = 0; c < 4; c++) out(call, c)[i] = 1; continue; } // white [INFERENCE]
      const d = st.d, tri = clamp(t[i], 0, d.T - 1);
      const a = d.indices[tri * 3], b = d.indices[tri * 3 + 1], cc = d.indices[tri * 3 + 2];
      for (let c = 0; c < 4; c++) out(call, c)[i] = (d.colors[a * 4 + c] * bx[i] + d.colors[b * 4 + c] * by[i] + d.colors[cc * 4 + c] * bz[i]) / 255;
    }
  },
  GetTriCoordVertices: (di) => (call) => {
    const st = withState(di), t = nI(call, 1);
    for (let i = 0; i < call.n; i++) {
      for (let k = 0; k < 3; k++) outI(call, k)[i] = st && st.d.T ? st.d.indices[clamp(t[i], 0, st.d.T - 1) * 3 + k] : 0;
    }
  },
  GetTriangleData: (di) => (call) => {
    // [INFERENCE] outputs Position, Normal, Binormal, Tangent of the reference (unskinned) pose, component space
    const st = withState(di), t = nI(call, 1), bx = nF(call, 2), by = nF(call, 3), bz = nF(call, 4), r = new Float64Array(12);
    for (let i = 0; i < call.n; i++) {
      if (!st || !st.d.T) { for (let c = 0; c < 12; c++) out(call, c)[i] = 0; continue; }
      triangleData(st.d, null, clamp(t[i], 0, st.d.T - 1), bx[i], by[i], bz[i], false, r);
      norm3(r, 3); norm3(r, 6); norm3(r, 9);
      for (let c = 0; c < 12; c++) out(call, c)[i] = r[c];
    }
  },
  GetSkinnedTriangleData: (di) => triData(di, false, false),
  GetSkinnedTriangleDataWS: (di) => triData(di, true, false),
  GetSkinnedTriangleDataInterpolated: (di) => triData(di, false, true),
  GetSkinnedTriangleDataWSInterpolated: (di) => triData(di, true, true),
};

export const SKELETAL_MESH_CPU_FUNCTIONS = Object.keys(CPU);

function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

function socketOrBone(f, idx) {
  const nb = f.filtered.length, n = nb + f.sockets.length;
  if (!n) return -1;
  const i = clamp(idx, 0, n - 1);
  return i < nb ? f.filtered[i] : f.socketOffset + (i - nb);
}

/**
 * GetSkinnedBoneData*: outputs Position(3), Rotation(4), Velocity(3). Bones index the pose; indices >= NumBones are
 * filtered sockets. Interpolated: Pos = lerp(Prev, Curr, Interp), Rotation = slerp; velocity = (Pos - Prev) * InvDt
 * ("Don't have enough information to get a better interpolated velocity", UE5.0) [INFERENCE: recalled].
 */
function boneData(di, ws, interp) {
  const P = new Float64Array(3), Q = new Float64Array(3), r = new Float64Array(4), rp = new Float64Array(4);
  return (call) => {
    const st = withState(di), bone = nI(call, 1), it = interp ? nF(call, 2) : null;
    for (let i = 0; i < call.n; i++) {
      let ok = false;
      if (st) {
        const d = st.d, b = bone[i];
        let ct, pt;
        if (b >= 0 && b < d.B) { ct = boneTransform(st.curr.pose, b); pt = boneTransform(st.prev.pose, b); ok = true; }
        else if (b >= d.B && b - d.B < di.filter.sockets.length) {
          const s = di.filter.sockets[b - d.B];
          ct = socketTransform(d, st.curr.pose, s); pt = socketTransform(d, st.prev.pose, s); ok = true;
        }
        if (ok) {
          P.set(ct.translation); Q.set(pt.translation); r.set(ct.rotation); rp.set(pt.rotation);
          if (ws) {
            const m = st.curr.matrix, pm = st.prev.matrix;
            const x = P[0], y = P[1], z = P[2], px = Q[0], py = Q[1], pz = Q[2];
            P[0] = x * m[0] + y * m[4] + z * m[8] + m[12]; P[1] = x * m[1] + y * m[5] + z * m[9] + m[13]; P[2] = x * m[2] + y * m[6] + z * m[10] + m[14];
            Q[0] = px * pm[0] + py * pm[4] + pz * pm[8] + pm[12]; Q[1] = px * pm[1] + py * pm[5] + pz * pm[9] + pm[13]; Q[2] = px * pm[2] + py * pm[6] + pz * pm[10] + pm[14];
            quatMul(st.curr.xform.rotation, r, r);
            quatMul(st.prev.xform.rotation, rp, rp);
          }
          let a = 1;
          if (interp) {
            a = it[i];
            for (let k = 0; k < 3; k++) P[k] = Q[k] + (P[k] - Q[k]) * a;
            quatSlerp(rp, r, a, r);
          }
          const inv = 1 / st.deltaTime;
          for (let k = 0; k < 3; k++) out(call, k)[i] = P[k];
          for (let k = 0; k < 4; k++) out(call, 3 + k)[i] = r[k];
          for (let k = 0; k < 3; k++) out(call, 7 + k)[i] = (P[k] - Q[k]) * inv;
        }
      }
      if (!ok) {
        for (let k = 0; k < 10; k++) out(call, k)[i] = 0;
        out(call, 6)[i] = 1; // identity rotation
      }
    }
  };
}

/** GetSkinnedTriangleData*: outputs Position, Velocity, Normal, Binormal, Tangent (15). */
function triData(di, ws, interp) {
  const c = new Float64Array(12), p = new Float64Array(12), o = new Float64Array(3);
  return (call) => {
    const st = withState(di), t = nI(call, 1), bx = nF(call, 2), by = nF(call, 3), bz = nF(call, 4), it = interp ? nF(call, 5) : null;
    for (let i = 0; i < call.n; i++) {
      if (!st || !st.d.T) { for (let k = 0; k < 15; k++) out(call, k)[i] = 0; continue; }
      const d = st.d, tri = clamp(t[i], 0, d.T - 1);
      triangleData(d, st.curr.skin, tri, bx[i], by[i], bz[i], true, c);
      triangleData(d, st.prev.skin, tri, bx[i], by[i], bz[i], true, p);
      let P0 = c[0], P1 = c[1], P2 = c[2], Q0 = p[0], Q1 = p[1], Q2 = p[2];
      const m = st.curr.matrix;
      if (ws) {
        const pm = st.prev.matrix;
        P0 = c[0] * m[0] + c[1] * m[4] + c[2] * m[8] + m[12]; P1 = c[0] * m[1] + c[1] * m[5] + c[2] * m[9] + m[13]; P2 = c[0] * m[2] + c[1] * m[6] + c[2] * m[10] + m[14];
        Q0 = p[0] * pm[0] + p[1] * pm[4] + p[2] * pm[8] + pm[12]; Q1 = p[0] * pm[1] + p[1] * pm[5] + p[2] * pm[9] + pm[13]; Q2 = p[0] * pm[2] + p[1] * pm[6] + p[2] * pm[10] + pm[14];
      }
      if (interp) {
        const a = it[i];
        P0 = Q0 + (P0 - Q0) * a; P1 = Q1 + (P1 - Q1) * a; P2 = Q2 + (P2 - Q2) * a;
      }
      const inv = 1 / st.deltaTime;
      out(call, 0)[i] = P0; out(call, 1)[i] = P1; out(call, 2)[i] = P2;
      out(call, 3)[i] = (P0 - Q0) * inv; out(call, 4)[i] = (P1 - Q1) * inv; out(call, 5)[i] = (P2 - Q2) * inv;
      // Normal, Binormal, Tangent: vectors through the component transform (no inverse transpose, as the HLSL), normalised
      for (let g = 0; g < 3; g++) {
        const x = c[3 + g * 3], y = c[4 + g * 3], z = c[5 + g * 3];
        if (ws) { o[0] = x * m[0] + y * m[4] + z * m[8]; o[1] = x * m[1] + y * m[5] + z * m[9]; o[2] = x * m[2] + y * m[6] + z * m[10]; }
        else { o[0] = x; o[1] = y; o[2] = z; }
        norm3(o, 0);
        out(call, 6 + g * 3)[i] = o[0]; out(call, 7 + g * 3)[i] = o[1]; out(call, 8 + g * 3)[i] = o[2];
      }
    }
  };
}

/**
 * Random triangle selection (UE5.0 RandomTriIndex):
 *  - sampling regions (FilteredTriangle / RandomTriCoord with SamplingRegions): area-weighted over the regions' triangles;
 *  - whole mesh with uniform (area-weighted) sampling support: alias table over all triangles;
 *  - otherwise: random section, then a random triangle of that section.
 * Then the barycentric coordinate from Rand2.
 */
function randomTri(di, mode) {
  const r2 = new Float32Array(2), bc = new Float64Array(3);
  return (call) => {
    const st = withState(di), ot = outI(call, 0);
    const rh = new RandomHelper(call, nI(call, 1), nI(call, 2), nI(call, 3));
    for (let i = 0; i < call.n; i++) {
      rh.at(i);
      if (!st || !st.d.T) { ot[i] = -1; out(call, 1)[i] = out(call, 2)[i] = out(call, 3)[i] = 0; continue; }
      const d = st.d, f = di.filter;
      let tri;
      if ((mode === "filtered" || (mode === "auto" && f.hasRegions)) && f.regionTris && f.regionTris.length) {
        tri = f.regionTris[aliasSample(f.regionAlias, rh.rand(), rh.rand())];
      } else if (d.uniformSampling) {
        if (!d.wholeAlias) d.wholeAlias = buildAliasTable(d.areas);
        tri = aliasSample(d.wholeAlias, rh.rand(), rh.rand());
      } else {
        const sec = d.sections[rh.randRange(0, d.sections.length - 1)];
        tri = sec.firstTriangle + rh.randRange(0, sec.numTriangles - 1);
      }
      rh.rand2(r2);
      randomBarycentric(r2[0], r2[1], bc);
      ot[i] = tri;
      out(call, 1)[i] = bc[0]; out(call, 2)[i] = bc[1]; out(call, 3)[i] = bc[2];
    }
  };
}

// ------------------------------------------------------------------------------------------------
// GPU

function gpuStatic(d) {
  if (d.gpu) return d.gpu;
  const V = d.V, K = d.K;
  const idxSize = d.B > 256 ? 2 : 1;
  // unlimited-influence layout: per vertex [indices (idxSize bytes each)] [weights]
  const bytes = new Uint8Array(Math.max(4, V * K * (idxSize + 1)));
  const lookup = new Uint32Array(Math.max(1, V));
  let off = 0;
  for (let v = 0; v < V; v++) {
    lookup[v] = ((off << 8) | K) >>> 0;
    for (let k = 0; k < K; k++) {
      const b = d.bIdx[v * K + k];
      bytes[off + k * idxSize] = b & 255;
      if (idxSize > 1) bytes[off + k * idxSize + 1] = b >> 8;
      bytes[off + K * idxSize + k] = d.bW[v * K + k];
    }
    off += K * (idxSize + 1);
  }
  const tangents = new Float32Array(V * 8);
  for (let v = 0; v < V; v++) {
    tangents.set(d.tangentX.subarray(v * 3, v * 3 + 3), v * 8);
    tangents.set(d.tangentZ.subarray(v * 4, v * 4 + 4), v * 8 + 4);
  }
  const numUV = d.uvs.length;
  const uv = new Float32Array(Math.max(2, V * numUV * 2));
  for (let v = 0; v < V; v++) for (let s = 0; s < numUV; s++) { uv[(v * numUV + s) * 2] = d.uvs[s][v * 2]; uv[(v * numUV + s) * 2 + 1] = d.uvs[s][v * 2 + 1]; }
  let color = null;
  if (d.colors) {
    color = new Uint8Array(V * 4);
    for (let v = 0; v < V; v++) { color[v * 4] = d.colors[v * 4 + 2]; color[v * 4 + 1] = d.colors[v * 4 + 1]; color[v * 4 + 2] = d.colors[v * 4]; color[v * 4 + 3] = d.colors[v * 4 + 3]; }
  }
  const alias = buildAliasTable(d.areas);
  const pa = new Uint32Array(Math.max(2, d.T * 2));
  for (let t = 0; t < d.T; t++) { pa[t * 2] = floatBits(alias.prob[t]); pa[t * 2 + 1] = alias.alias[t]; }
  d.gpu = {
    index: uintBuffer(d.indices, 1),
    vertex: floatBuffer(d.positions, 1),
    skinWeight: { kind: "buffer", format: "uint8", components: 1, data: bytes },
    skinLookup: uintBuffer(lookup, 1),
    matOffset: uintBuffer(new Uint32Array(Math.max(1, V)), 1),
    tangent: floatBuffer(tangents, 4),
    texcoord: floatBuffer(uv, 2),
    color: color ? { kind: "buffer", format: "unorm8", components: 4, data: color } : { kind: "buffer", format: "unorm8", components: 4, data: new Uint8Array([255, 255, 255, 255]) },
    probAlias: uintBuffer(pa, 1),
    idxSize, numUV,
  };
  return d.gpu;
}

/** Per tick dynamic GPU buffers (bone matrices, sampling bones) for one DI instance's filter. */
function gpuDynamic(di, st) {
  const tick = st.tick;
  if (di.gpuDyn && di.gpuDyn.tick === tick && di.gpuDyn.st === st && di.gpuDyn.valid) return di.gpuDyn;
  const d = st.d, f = di.filter;
  const n = d.B + f.sockets.length;
  const mk = (s) => {
    const a = new Float32Array(Math.max(12, n * 12));
    for (let b = 0; b < d.B; b++) {
      const o = b * 10;
      a.set([s.pose[o], s.pose[o + 1], s.pose[o + 2], 0, s.pose[o + 3], s.pose[o + 4], s.pose[o + 5], s.pose[o + 6], s.pose[o + 7], s.pose[o + 8], s.pose[o + 9], d.parents[b]], b * 12);
    }
    f.sockets.forEach((sk, i) => {
      const t = socketTransform(d, s.pose, sk);
      a.set([...t.translation, 0, ...t.rotation, ...t.scale, sk.bone], (d.B + i) * 12);
    });
    return floatBuffer(a, 4);
  };
  di.gpuDyn = {
    tick, st, valid: true,
    currBones: floatBuffer(st.curr.skin.length ? st.curr.skin : new Float32Array(12), 4),
    prevBones: floatBuffer(st.prev.skin.length ? st.prev.skin : new Float32Array(12), 4),
    currSampling: mk(st.curr), prevSampling: mk(st.prev),
    filtered: uintBuffer(Uint32Array.from([...f.filtered, ...f.unfiltered].length ? [...f.filtered, ...f.unfiltered] : [0]), 1),
  };
  return di.gpuDyn;
}

const I = (v) => Int32Array.of(v | 0);
const U = (v) => Uint32Array.of(v >>> 0);
const F = (v) => Float32Array.of(v);

function gpuBind(di, st, abiDI, bind, frame) {
  const d = st && st.d;
  const g = d ? gpuStatic(d) : null;
  const dyn = st ? gpuDynamic(di, st) : null;
  const f = st ? di.filter : null;
  const invDt = st ? 1 / st.deltaTime : frame && frame.deltaTime > 0 ? 1 / frame.deltaTime : 60;
  const curM = st ? st.curr.matrix : identityMatrix();
  const prevM = st ? st.prev.matrix : identityMatrix();
  const curQ = st ? st.curr.xform.rotation : [0, 0, 0, 1];
  const prevQ = st ? st.prev.xform.rotation : [0, 0, 0, 1];
  const features = d ? (d.uniformSampling ? 1 : 0) | 4 : 0;
  for (const field of abiDI.fields) {
    if (!field.bound) continue;
    let r;
    switch (field.name) {
      case "MeshIndexBuffer": r = g ? g.index : emptyBuffer("uint"); break;
      case "MeshVertexBuffer": r = g ? g.vertex : emptyBuffer("float"); break;
      case "MeshSkinWeightBuffer": r = g ? g.skinWeight : emptyBuffer("uint8"); break;
      case "MeshSkinWeightLookupBuffer": r = g ? g.skinLookup : emptyBuffer("uint"); break;
      case "MeshCurrBonesBuffer": r = dyn ? dyn.currBones : emptyBuffer("float", 4); break;
      case "MeshPrevBonesBuffer": r = dyn ? dyn.prevBones : emptyBuffer("float", 4); break;
      case "MeshCurrSamplingBonesBuffer": r = dyn ? dyn.currSampling : emptyBuffer("float", 4); break;
      case "MeshPrevSamplingBonesBuffer": r = dyn ? dyn.prevSampling : emptyBuffer("float", 4); break;
      case "MeshTangentBuffer": r = g ? g.tangent : emptyBuffer("float", 4); break;
      case "MeshTexCoordBuffer": r = g ? g.texcoord : emptyBuffer("float", 2); break;
      case "MeshColorBuffer": r = g ? g.color : emptyBuffer("unorm8", 4); break;
      case "MeshTriangleSamplerProbAliasBuffer": r = g ? g.probAlias : emptyBuffer("uint"); break;
      case "MeshTriangleMatricesOffsetBuffer": r = g ? g.matOffset : emptyBuffer("uint"); break;
      case "FilteredAndUnfilteredBones": r = dyn ? dyn.filtered : emptyBuffer("uint"); break;
      case "MeshSamplingRegionsProbAliasBuffer": case "MeshSampleRegionsTriangleIndices": case "MeshSampleRegionsVertices":
      case "UvMappingBuffer": case "ConnectivityBuffer":
        r = emptyBuffer("uint"); break; // never bound in the B1 data
      case "MeshTriangleCount": r = I(d ? d.T : 0); break;
      case "MeshVertexCount": r = I(d ? d.V : 0); break;
      case "MeshWeightStride": r = I(d ? d.K * 2 : 0); break; // packed path stride (unused: bit 2 is set)
      case "MeshSkinWeightIndexSize": r = I(g ? g.idxSize : 1); break;
      case "MeshNumTexCoord": r = I(g ? g.numUV : 0); break;
      case "MeshNumWeights": r = I(d ? d.K : 0); break;
      case "NumBones": r = I(d ? d.B : 0); break;
      case "NumFilteredBones": r = I(f ? f.filtered.length : 0); break;
      case "NumUnfilteredBones": r = I(f ? f.unfiltered.length : 0); break;
      case "RandomMaxBone": r = I(d ? d.B - (f.exclude >= 0 ? 2 : 1) : 0); break;
      case "ExcludeBoneIndex": r = I(f ? f.exclude : -1); break;
      case "NumFilteredSockets": r = I(f ? f.sockets.length : 0); break;
      case "FilteredSocketBoneOffset": r = I(d ? d.B : 0); break;
      case "MeshNumSamplingRegionTriangles": case "MeshNumSamplingRegionVertices": case "UvMappingBufferLength":
      case "UvMappingSet": case "ConnectivityBufferLength": case "ConnectivityMaxAdjacentPerVertex":
        r = I(0); break;
      case "InstanceTransform": r = Float32Array.from(curM); break;
      case "InstancePrevTransform": r = Float32Array.from(prevM); break;
      case "InstanceRotation": r = Float32Array.from(curQ); break;
      case "InstancePrevRotation": r = Float32Array.from(prevQ); break;
      case "InstanceInvDeltaTime": r = F(invDt); break;
      case "EnabledFeatures": r = U(features); break;
      default:
        di.unsupported.push(field.name);
        continue;
    }
    if (field.kind === "P") setConstField(bind, field, r);
    else setResourceField(bind, field, r);
  }
}
