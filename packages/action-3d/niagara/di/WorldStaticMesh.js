// WorldStaticMesh.js — UNiagaraDataInterfaceStaticMesh (UE5.0) for the browser Niagara emulator.
//
// GPU field meanings recovered from the disassembly (shaders/asm/CDFD63AC….asm and the 69 other shaders); the ABI
// names several of them only by position (P0, P1, P3, P9, P11, P19, P20) or under a recalled name that does not match
// what the code does with the slot. Only these components are read anywhere in the data:
//   P0.x  int   NumTriangles             (index clamp [0, P0.x - 1])
//   P1    int   NumVertices              (vertex clamp)
//   P2    int   NumUVs                   (never bound)
//   P3    int   HasColors                (colour read or 1.0)
//   P9    int   HasUniformSampling       (guards the per-triangle alias table)
//   P11.x int   NumSections              (section pick: floor(rand * P11.x))
//   P19   float4x4 InstanceTransform     (positions, rows = FMatrix rows)
//   P20   float4x4 InstanceTransformInverseTransposed (normals)
//   MeshIndexBuffer      Buffer<uint>   indices
//   MeshVertexBuffer     Buffer<float>  3 floats per vertex (cm, mesh space)
//   MeshTangentBuffer    Buffer<float4> [2v] = TangentX, [2v+1] = TangentZ (w = binormal sign)
//   MeshTexCoordBuffer   Buffer<float2> [v * NumUVs + set] (never bound)
//   MeshColorBuffer      Buffer<float4> unorm8 FColor memory (B, G, R, A)
//   "MeshTriangleBuffer" Buffer<uint4>  per section: FirstTriangle, NumTriangles, asuint(Prob), Alias (section alias table)
//   "MeshSectionBuffer"  Buffer<uint2>  per triangle: asuint(Prob), Alias relative to the section's first triangle
// Sampling: section = alias(rand0, rand1) over sections; tri = First + floor(rand2 * Num); with HasUniformSampling,
// tri = rand3 < Prob[tri] ? tri : First + Alias[tri]; then the barycentric coordinate (sqrt form).
//
// World adapter: world.staticMesh(ref) -> StaticMeshSource (WorldAdapter.js).

import {
  RandomHelper, aliasSample, buildAliasTable, floatBits, identityMatrix, invertMatrix, randomBarycentric,
  transformToMatrix, transposeMatrix, IDENTITY_TRANSFORM,
} from "./WorldMath.js";
import { prepareSkeletalMesh } from "./WorldSkeletalMesh.js";
import { emptyBuffer, floatBuffer, setConstField, setResourceField, uintBuffer } from "./WorldGpu.js";

const I3 = (a, b = 0, c = 0) => Int32Array.of(a | 0, b | 0, c | 0);
const I = (v) => Int32Array.of(v | 0);

function sampling(d) {
  if (d.staticSampling) return d.staticSampling;
  const secs = d.sections.map((s) => {
    const w = [];
    for (let t = 0; t < s.numTriangles; t++) w.push(d.areas[s.firstTriangle + t]);
    const area = w.reduce((a, b) => a + b, 0);
    return { ...s, area, alias: buildAliasTable(w) };
  });
  // [INFERENCE] section weights = section area with uniform sampling, triangle count otherwise
  const secAlias = buildAliasTable(secs.map((s) => (d.uniformSampling ? s.area : s.numTriangles)));
  d.staticSampling = { secs, secAlias };
  return d.staticSampling;
}

export class StaticMeshDI {
  static create(def, scope) {
    return new StaticMeshDI(def, scope);
  }

  constructor(def, scope) {
    this.def = def || {};
    this.scope = scope || {};
    const props = this.def.props || {};
    this.ref = {
      kind: "StaticMesh",
      systemKey: scope.system && scope.system.key,
      emitter: scope.emitter ? scope.emitter.name : null,
      diName: this.def.name,
      mesh: props.DefaultMesh || null, // {path, name, ...} raw object ref; the VFX meshes are exported (meshes/index.json)
      sourceMode: String(props.SourceMode || "ENDIStaticMesh_SourceMode::Default").replace(/^.*::/, ""),
      owner: scope.system ? scope.system.ownerUE : null,
      def: this.def,
    };
    this.world = scope.world || {};
    this.source = undefined;
    this.userObject = scope.userObject;
    this.curr = identityMatrix();
    this.prev = identityMatrix();
    this.dt = 1 / 60;
    this.ticked = false;
    this.unsupported = [];
  }

  data() {
    if (this.source === undefined) {
      const u = this.userObject;
      this.source = u && u.asset ? u : (this.world.staticMesh && this.world.staticMesh({ ...this.ref, userObject: u })) || null;
    }
    return this.source ? prepareSkeletalMesh(this.source.asset) : null;
  }

  /** Mesh-to-world: the source's transform, else the system owner (DefaultMeshOnly meshes ride on the component). */
  transformNow() {
    const s = this.source;
    if (s && s.componentTransform) return s.componentTransform;
    const o = this.scope.system && this.scope.system.ownerUE;
    if (o) return { translation: o.position || [0, 0, 0], rotation: o.rotation || [0, 0, 0, 1], scale: o.scale || [1, 1, 1] };
    return IDENTITY_TRANSFORM;
  }

  tick(frame) {
    this.data();
    if (this.source && this.source.update) this.source.update(frame);
    const m = transformToMatrix(this.transformNow());
    if (this.ticked) this.prev.set(this.curr);
    else this.prev.set(m);
    this.curr.set(m);
    this.ticked = true;
    if (frame && frame.deltaTime > 0) this.dt = frame.deltaTime;
  }

  ensure() {
    const d = this.data();
    if (!this.ticked) this.tick(null);
    return d;
  }

  cpu(fnInfo) {
    if (fnInfo.name === "RandomTriangle") return (call) => this.randomTriangle(call);
    if (fnInfo.name === "GetTriangleWS") return (call) => this.getTriangle(call, true);
    if (fnInfo.name === "GetTriangle") return (call) => this.getTriangle(call, false);
    if (fnInfo.name === "GetTriangleCount") return (call) => { const d = this.ensure(); for (let i = 0; i < call.n; i++) call.outI[0][i] = d ? d.T : 0; };
    if (fnInfo.name === "IsValidTriangle") return (call) => { const d = this.ensure(); for (let i = 0; i < call.n; i++) call.outI[0][i] = d && call.inI[1][i] >= 0 && call.inI[1][i] < d.T ? -1 : 0; };
    return null;
  }

  pickTriangle(d, rh) {
    const s = sampling(d);
    const sec = s.secs[aliasSample(s.secAlias, rh.rand(), rh.rand())];
    if (!sec || !sec.numTriangles) return 0;
    let tri = sec.firstTriangle + Math.min(Math.trunc(rh.rand() * sec.numTriangles), sec.numTriangles - 1);
    if (d.uniformSampling) {
      const local = tri - sec.firstTriangle;
      if (!(rh.rand() < sec.alias.prob[local])) tri = sec.firstTriangle + sec.alias.alias[local];
    }
    return tri;
  }

  randomTriangle(call) {
    const d = this.ensure();
    const rh = new RandomHelper(call, call.inI[1], call.inI[2], call.inI[3]);
    const r2 = new Float32Array(2), bc = new Float64Array(3);
    for (let i = 0; i < call.n; i++) {
      rh.at(i);
      if (!d || !d.T) { call.outI[0][i] = -1; call.outF[1][i] = call.outF[2][i] = call.outF[3][i] = 0; continue; }
      call.outI[0][i] = this.pickTriangle(d, rh);
      rh.rand2(r2);
      randomBarycentric(r2[0], r2[1], bc);
      call.outF[1][i] = bc[0]; call.outF[2][i] = bc[1]; call.outF[3][i] = bc[2];
    }
  }

  /** GetTriangle(WS): Position, Velocity, Normal, Bitangent, Tangent [INFERENCE: same order as the skeletal mesh DI]. */
  getTriangle(call, ws) {
    const d = this.ensure();
    const tri = call.inI[1], bx = call.inF[2], by = call.inF[3], bz = call.inF[4];
    const m = this.curr, pm = this.prev;
    const nm = transposeMatrix(invertMatrix(m) || identityMatrix());
    const r = new Float64Array(12), o = (k, i, v) => (call.outF[k][i] = v);
    for (let i = 0; i < call.n; i++) {
      if (!d || !d.T) { for (let k = 0; k < 15; k++) o(k, i, 0); continue; }
      const t = Math.min(Math.max(tri[i], 0), d.T - 1);
      triangleLocal(d, t, bx[i], by[i], bz[i], r);
      let P = [r[0], r[1], r[2]], Q = [r[0], r[1], r[2]];
      if (ws) {
        P = [r[0] * m[0] + r[1] * m[4] + r[2] * m[8] + m[12], r[0] * m[1] + r[1] * m[5] + r[2] * m[9] + m[13], r[0] * m[2] + r[1] * m[6] + r[2] * m[10] + m[14]];
        Q = [r[0] * pm[0] + r[1] * pm[4] + r[2] * pm[8] + pm[12], r[0] * pm[1] + r[1] * pm[5] + r[2] * pm[9] + pm[13], r[0] * pm[2] + r[1] * pm[6] + r[2] * pm[10] + pm[14]];
      }
      for (let k = 0; k < 3; k++) { o(k, i, P[k]); o(3 + k, i, (P[k] - Q[k]) / this.dt); }
      for (let g = 0; g < 3; g++) {
        const x = r[3 + g * 3], y = r[4 + g * 3], z = r[5 + g * 3];
        const M = g === 0 ? nm : m;
        let v = ws ? [x * M[0] + y * M[4] + z * M[8], x * M[1] + y * M[5] + z * M[9], x * M[2] + y * M[6] + z * M[10]] : [x, y, z];
        const l = Math.hypot(v[0], v[1], v[2]) || 1;
        for (let k = 0; k < 3; k++) o(6 + g * 3 + k, i, v[k] / l);
      }
    }
  }

  gpu(abiDI, bind, frame) {
    const d = this.ensure();
    const g = d ? gpuStatic(d) : null;
    const nm = transposeMatrix(invertMatrix(this.curr) || identityMatrix());
    for (const field of abiDI.fields) {
      if (!field.bound) continue;
      let r;
      switch (field.name) {
        case "P0": r = I3(d ? d.T : 0, d ? d.T : 0, 0); break;
        case "P1": r = I(d ? d.V : 0); break;
        case "P2": r = I(d ? d.uvs.length : 0); break;
        case "P3": r = I(d && d.colors ? 1 : 0); break;
        case "P9": r = I(d && d.uniformSampling ? 1 : 0); break;
        case "P11": r = I3(d ? d.sections.length : 0, d ? d.sections.length : 0, 0); break;
        case "P19": r = Float32Array.from(this.curr); break;
        case "P20": r = Float32Array.from(nm); break;
        case "MeshIndexBuffer": r = g ? g.index : emptyBuffer("uint"); break;
        case "MeshVertexBuffer": r = g ? g.vertex : emptyBuffer("float"); break;
        case "MeshTangentBuffer": r = g ? g.tangent : emptyBuffer("float", 4); break;
        case "MeshTexCoordBuffer": r = g ? g.texcoord : emptyBuffer("float", 2); break;
        case "MeshColorBuffer": r = g ? g.color : emptyBuffer("unorm8", 4); break;
        case "MeshSectionBuffer": r = g ? g.triAlias : emptyBuffer("uint", 2); break;
        case "MeshTriangleBuffer": r = g ? g.sections : emptyBuffer("uint", 4); break;
        default:
          this.unsupported.push(field.name);
          continue;
      }
      if (field.kind === "P") setConstField(bind, field, r);
      else setResourceField(bind, field, r);
    }
  }

  dispose() {
    this.source = null;
  }

  setUserObject(obj) {
    this.userObject = obj;
    this.source = undefined;
  }
}

function triangleLocal(d, t, bx, by, bz, out) {
  const ids = [d.indices[t * 3], d.indices[t * 3 + 1], d.indices[t * 3 + 2]], w = [bx, by, bz];
  out.fill(0);
  for (let k = 0; k < 3; k++) {
    const v = ids[k];
    const X = [d.tangentX[v * 3], d.tangentX[v * 3 + 1], d.tangentX[v * 3 + 2]];
    const Z = [d.tangentZ[v * 4], d.tangentZ[v * 4 + 1], d.tangentZ[v * 4 + 2]], s = d.tangentZ[v * 4 + 3] < 0 ? -1 : 1;
    const B = [(Z[1] * X[2] - Z[2] * X[1]) * s, (Z[2] * X[0] - Z[0] * X[2]) * s, (Z[0] * X[1] - Z[1] * X[0]) * s];
    for (let c = 0; c < 3; c++) {
      out[c] += d.positions[v * 3 + c] * w[k];
      out[3 + c] += Z[c] * w[k];
      out[6 + c] += B[c] * w[k];
      out[9 + c] += X[c] * w[k];
    }
  }
  return out;
}

function gpuStatic(d) {
  if (d.staticGpu) return d.staticGpu;
  const s = sampling(d);
  const V = d.V;
  const tangents = new Float32Array(Math.max(8, V * 8));
  for (let v = 0; v < V; v++) {
    tangents.set(d.tangentX.subarray(v * 3, v * 3 + 3), v * 8);
    tangents.set(d.tangentZ.subarray(v * 4, v * 4 + 4), v * 8 + 4);
  }
  const numUV = d.uvs.length;
  const uv = new Float32Array(Math.max(2, V * numUV * 2));
  for (let v = 0; v < V; v++) for (let k = 0; k < numUV; k++) { uv[(v * numUV + k) * 2] = d.uvs[k][v * 2]; uv[(v * numUV + k) * 2 + 1] = d.uvs[k][v * 2 + 1]; }
  let color = new Uint8Array([255, 255, 255, 255]);
  if (d.colors) {
    color = new Uint8Array(V * 4);
    for (let v = 0; v < V; v++) { color[v * 4] = d.colors[v * 4 + 2]; color[v * 4 + 1] = d.colors[v * 4 + 1]; color[v * 4 + 2] = d.colors[v * 4]; color[v * 4 + 3] = d.colors[v * 4 + 3]; }
  }
  const triAlias = new Uint32Array(Math.max(2, d.T * 2));
  const secs = new Uint32Array(Math.max(4, s.secs.length * 4));
  s.secs.forEach((sec, i) => {
    secs[i * 4] = sec.firstTriangle; secs[i * 4 + 1] = sec.numTriangles;
    secs[i * 4 + 2] = floatBits(s.secAlias.prob[i]); secs[i * 4 + 3] = s.secAlias.alias[i];
    for (let t = 0; t < sec.numTriangles; t++) {
      triAlias[(sec.firstTriangle + t) * 2] = floatBits(sec.alias.prob[t]);
      triAlias[(sec.firstTriangle + t) * 2 + 1] = sec.alias.alias[t];
    }
  });
  d.staticGpu = {
    index: uintBuffer(d.indices, 1),
    vertex: floatBuffer(d.positions, 1),
    tangent: floatBuffer(tangents, 4),
    texcoord: floatBuffer(uv, 2),
    color: { kind: "buffer", format: "unorm8", components: 4, data: color },
    triAlias: uintBuffer(triAlias, 2),
    sections: uintBuffer(secs, 4),
  };
  return d.staticGpu;
}
