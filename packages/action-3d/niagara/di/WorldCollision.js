// WorldCollision.js — UNiagaraDataInterfaceCollisionQuery, UNiagaraDataInterfaceAsyncGpuTrace and
// UNiagaraDataInterfaceGBuffer (UE5.0) for the browser Niagara emulator, plus the binding of the View /
// SceneTexturesStruct resource-table entries those shaders read.
//
// CPU (VectorVM): PerformCollisionQuerySyncCPU / PerformCollisionQueryAsyncCPU through world.raycastUE.
//   Sync  inputs  [DI, TraceStartWorld.xyz, TraceEndWorld.xyz, TraceChannel, SkipTrace]
//         outputs [CollisionValid, IsTraceInsideMesh, CollisionPosWorld.xyz, CollisionNormal.xyz,
//                  CollisionMaterialFriction, CollisionMaterialRestitution, CollisionMaterialIndex]
//   Async inputs  [DI, PreviousFrameQueryID, TraceStartWorld.xyz, TraceEndWorld.xyz, TraceChannel, SkipTrace]
//         outputs [CurrentFrameQueryID, then the 11 Sync outputs]
//   Async queries submitted in tick N are answered in tick N+1 by ID (ID = index + 1; 0 = none) [INFERENCE: UE's
//   FNiagaraDICollisionQueryBatch double buffer; the +1 encoding is recalled].
// GPU:
//   global distance field: GlobalDistanceFieldPageAtlasTexture / PageTableTexture + clipmap parameters
//     (WorldGdf.js); MaxGlobalDFAOConeDistance > 0 is the shaders' "distance field valid" flag; SystemLWCTile = 0.
//   depth-buffer collisions: SceneTexturesStruct.SceneDepthTexture (device Z), GBufferATexture (normal * 0.5 + 0.5),
//     PointClampSampler, plus View fields filled by the core (see WorldAdapter.js "sceneTextures").
//   AsyncGpuTrace: RayRequests RWStructuredBuffer (32 B: Origin.xyz, TFar, Direction.xyz, CollisionGroup),
//     IntersectionResults StructuredBuffer (32 B: HitPosition.xyz, HitT (> 0 = hit), WorldNormal.xyz, pad),
//     RayTraceCounts RWBuffer<uint> ([offset] = ray count, [offset+1], [offset+2] = 1). Requests written by a dispatch
//     are traced with world.raycastUE at the next tick and read back by the particles one frame later (UE's latency).

import { GlobalDistanceField, GDF_INVALID_PAGE } from "./WorldGdf.js";
import { emptyBuffer, setConstField, setResourceField, setResourceTableEntry } from "./WorldGpu.js";

const NIAGARA_TRUE = -1;
const F3 = (a = 0, b = 0, c = 0) => Float32Array.of(a, b, c);

function hitOf(world, start, end, channel) {
  if (!world || !world.raycastUE) return null;
  return world.raycastUE(start, end, { channel }) || null;
}

export class CollisionQueryDI {
  static create(def, scope) {
    return new CollisionQueryDI(def, scope);
  }

  constructor(def, scope) {
    this.def = def || {};
    this.scope = scope || {};
    this.world = this.scope.world || {};
    this.pending = [];
    this.previous = [];
    this.unsupported = [];
  }

  tick(frame) {
    this.previous = this.pending;
    this.pending = [];
    this.frame = frame;
  }

  cpu(fnInfo) {
    if (fnInfo.name === "PerformCollisionQuerySyncCPU") return (call) => this.sync(call);
    if (fnInfo.name === "PerformCollisionQueryAsyncCPU") return (call) => this.async(call);
    return null;
  }

  sync(call) {
    const f = call.inF, I = call.inI, oF = call.outF, oI = call.outI;
    for (let i = 0; i < call.n; i++) {
      const skip = I[8][i] !== 0;
      const h = skip ? null : hitOf(this.world, [f[1][i], f[2][i], f[3][i]], [f[4][i], f[5][i], f[6][i]], I[7][i]);
      writeResult(h, oF, oI, 0, i);
    }
  }

  async(call) {
    const f = call.inF, I = call.inI, oF = call.outF, oI = call.outI;
    for (let i = 0; i < call.n; i++) {
      const prevId = I[1][i];
      const res = prevId > 0 && prevId <= this.previous.length ? this.previous[prevId - 1] : undefined;
      writeResult(res === undefined ? null : res, oF, oI, 1, i);
      if (I[9][i] !== 0) { oI[0][i] = 0; continue; }
      this.pending.push(hitOf(this.world, [f[2][i], f[3][i], f[4][i]], [f[5][i], f[6][i], f[7][i]], I[8][i]));
      oI[0][i] = this.pending.length;
    }
  }

  gpu(abiDI, bind, frame) {
    const gdf = worldGdf(this.world);
    const params = gdf ? gdf.shaderParameters() : null;
    const tex = gdf ? gdf.gpuResources() : emptyGdfTextures();
    for (const field of abiDI.fields) {
      if (!field.bound) continue;
      if (field.name === "SystemLWCTile") { setConstField(bind, field, F3()); continue; }
      if (field.name === "GlobalDistanceFieldPageAtlasTexture") { setResourceField(bind, field, tex.pageAtlas); continue; }
      if (field.name === "GlobalDistanceFieldPageTableTexture") { setResourceField(bind, field, tex.pageTable); continue; }
      if (field.kind === "P" && field.name in NO_GDF) { setConstField(bind, field, params ? params[field.name] : NO_GDF[field.name]); continue; }
      if (field.kind === "R") { setResourceField(bind, field, field.reg === "s" ? GDF_SAMPLER : emptyGdfTextures().pageAtlas); this.unsupported.push(field.name); continue; }
      this.unsupported.push(field.name);
    }
    if (bind.shader) bindWorldResourceTable(bind.shader, bind, this.world, frame);
  }
}

const NO_GDF = {
  GlobalVolumeCenterAndExtent: new Float32Array(24),
  GlobalVolumeWorldToUVAddAndMul: new Float32Array(24),
  GlobalDistanceFieldClipmapSizeInPages: Int32Array.of(1),
  GlobalDistanceFieldInvPageAtlasSize: F3(1, 1, 1),
  GlobalVolumeTexelSize: Float32Array.of(1 / 128),
  NumGlobalSDFClipmaps: Int32Array.of(0),
  MaxGlobalDFAOConeDistance: Float32Array.of(0),
  // declared in FGlobalDistanceFieldParameters2 but never bound in the data
  GlobalDistanceFieldMipWorldToUVScale: new Float32Array(24),
  GlobalDistanceFieldMipWorldToUVBias: new Float32Array(24),
  GlobalDistanceFieldMipFactor: Float32Array.of(0),
  GlobalDistanceFieldMipTransition: Float32Array.of(0),
  GlobalDistanceFieldInvCoverageAtlasSize: F3(1, 1, 1),
  GlobalVolumeDimension: Float32Array.of(128),
};
const GDF_SAMPLER = { filter: "linear", mipFilter: "point", address: "clamp" };
let emptyGdf = null;
function emptyGdfTextures() {
  if (!emptyGdf) emptyGdf = {
    pageAtlas: { kind: "texture", dim: "3d", width: 1, height: 1, depth: 1, format: "unorm8", components: 1, mips: [new Uint8Array([255])] },
    pageTable: { kind: "texture", dim: "3d", width: 1, height: 1, depth: 1, format: "uint", components: 1, mips: [Uint32Array.of(GDF_INVALID_PAGE)] },
  };
  return emptyGdf;
}

const gdfCache = new WeakMap();
/** world.globalDistanceField() -> GlobalDistanceField | null (asked every dispatch: the integrator may recentre or swap
 *  it); else world.signedDistanceUE (+ gdfOptions) -> built once per adapter. */
function worldGdf(world) {
  if (!world) return null;
  if (world.globalDistanceField) return world.globalDistanceField() || null;
  if (!world.signedDistanceUE) return null;
  if (!gdfCache.has(world)) {
    const g = new GlobalDistanceField(world.gdfOptions || {});
    g.build({ signedDistance: (x, y, z, m) => world.signedDistanceUE([x, y, z], m) });
    gdfCache.set(world, g);
  }
  return gdfCache.get(world);
}

function writeResult(h, oF, oI, base, i) {
  if (h) {
    oI[base][i] = NIAGARA_TRUE;
    oI[base + 1][i] = h.insideMesh ? NIAGARA_TRUE : 0;
    for (let k = 0; k < 3; k++) { oF[base + 2 + k][i] = h.position[k]; oF[base + 5 + k][i] = h.normal[k]; }
    oF[base + 8][i] = h.friction ?? 0.7;
    oF[base + 9][i] = h.restitution ?? 0.3;
    oI[base + 10][i] = h.surfaceType ?? 0;
  } else {
    oI[base][i] = 0;
    oI[base + 1][i] = 0;
    for (let k = 0; k < 6; k++) oF[base + 2 + k][i] = 0;
    oF[base + 8][i] = 0; oF[base + 9][i] = 0; oI[base + 10][i] = 0;
  }
}

// ------------------------------------------------------------------------------------------------
// Resource-table entries (View.*, SceneTexturesStruct.*)

const sceneCache = new WeakMap();
function sceneTextures(world, frame) {
  const key = frame ? frame.tickCounter ?? frame : null;
  const c = sceneCache.get(world);
  if (c && c.key === key && key !== null) return c.tex;
  const st = world && world.sceneTextures ? world.sceneTextures(frame) : null;
  let tex;
  if (st && st.deviceZ) {
    const { width: W, height: H } = st;
    const a = new Float32Array(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      const n = st.worldNormal;
      a[i * 4] = n ? n[i * 3] * 0.5 + 0.5 : 0.5;
      a[i * 4 + 1] = n ? n[i * 3 + 1] * 0.5 + 0.5 : 0.5;
      a[i * 4 + 2] = n ? n[i * 3 + 2] * 0.5 + 0.5 : 1;
      a[i * 4 + 3] = 0;
    }
    tex = {
      depth: { kind: "texture", dim: "2d", width: W, height: H, format: "float", components: 1, mips: [st.deviceZ] },
      gbufferA: { kind: "texture", dim: "2d", width: W, height: H, format: "float", components: 4, mips: [a] },
      gbufferB: { kind: "texture", dim: "2d", width: W, height: H, format: "float", components: 4, mips: [st.gbufferB || new Float32Array(W * H * 4)] },
    };
  } else {
    tex = {
      depth: { kind: "texture", dim: "2d", width: 1, height: 1, format: "float", components: 1, mips: [Float32Array.of(0)] },
      gbufferA: { kind: "texture", dim: "2d", width: 1, height: 1, format: "float", components: 4, mips: [Float32Array.of(0.5, 0.5, 1, 0)] },
      gbufferB: { kind: "texture", dim: "2d", width: 1, height: 1, format: "float", components: 4, mips: [new Float32Array(4)] },
    };
  }
  sceneCache.set(world, { key, tex });
  return tex;
}

const POINT_CLAMP = { filter: "point", mipFilter: "point", address: "clamp" };

/**
 * Bind every View / SceneTexturesStruct resource-table entry of an ABI shader. Returns the names it could not bind.
 * Known entries: View.Resource[41] (sampler of the global distance field atlas: trilinear clamp),
 * SceneTexturesStruct.SceneDepthTexture / GBufferATexture / GBufferBTexture / PointClampSampler.
 */
export function bindWorldResourceTable(shader, bind, world, frame) {
  const missing = [];
  for (const e of shader.resourceTable || []) {
    let res = null;
    if (e.uniformBuffer === "View" && e.reg === "s") res = GDF_SAMPLER;
    else if (e.uniformBuffer === "SceneTexturesStruct") {
      const n = e.name.replace("SceneTexturesStruct.", "");
      if (e.reg === "s") res = POINT_CLAMP;
      else {
        const t = sceneTextures(world, frame);
        res = n === "SceneDepthTexture" ? t.depth : n === "GBufferATexture" ? t.gbufferA : n === "GBufferBTexture" ? t.gbufferB : null;
      }
    }
    if (res) setResourceTableEntry(bind, e, res);
    else missing.push(e.name);
  }
  return missing;
}

// ------------------------------------------------------------------------------------------------
// GBuffer DI: no VM functions; its GPU functions read the scene textures through the resource table.

export class GBufferDI {
  static create(def, scope) {
    return new GBufferDI(def, scope);
  }
  constructor(def, scope) {
    this.world = (scope && scope.world) || {};
    this.unsupported = [];
  }
  cpu() {
    return null;
  }
  gpu(abiDI, bind, frame) {
    for (const f of abiDI.fields) if (f.bound) this.unsupported.push(f.name);
    if (bind.shader) bindWorldResourceTable(bind.shader, bind, this.world, frame);
  }
}

// ------------------------------------------------------------------------------------------------
// AsyncGpuTrace DI

const REQ_STRIDE = 32;

export class AsyncGpuTraceDI {
  static create(def, scope) {
    return new AsyncGpuTraceDI(def, scope);
  }

  constructor(def, scope) {
    this.def = def || {};
    this.scope = scope || {};
    this.world = this.scope.world || {};
    const props = this.def.props || {};
    this.tracesPerParticle = props.MaxTracesPerParticle ?? 1;
    this.capacity = 0;
    this.ensure(this.wantedCapacity());
    this.unsupported = [];
    this.traced = 0;
  }

  wantedCapacity() {
    const e = this.scope.emitter;
    const n = e ? Math.max(e.capacity || 0, (e.data && e.data.count) || 0) : 0;
    return Math.max(64, Math.ceil(n * this.tracesPerParticle)); // [INFERENCE] UE: MaxTracesPerParticle * max instances
  }

  ensure(n) {
    if (n <= this.capacity) return;
    this.capacity = n;
    this.requests = { kind: "structured", stride: REQ_STRIDE, data: new ArrayBuffer(n * REQ_STRIDE) };
    this.results = { kind: "structured", stride: REQ_STRIDE, data: new ArrayBuffer(n * REQ_STRIDE) };
    this.counts = { kind: "buffer", format: "uint", components: 1, data: new Uint32Array(3) };
  }

  /** Trace last dispatch's requests; results become visible to this tick's dispatch. */
  tick(frame) {
    const cnt = this.counts.data;
    const n = Math.min(cnt[0], this.capacity);
    const req = new DataView(this.requests.data), res = new DataView(this.results.data);
    new Uint8Array(this.results.data).fill(0);
    for (let i = 0; i < n; i++) {
      const o = i * REQ_STRIDE;
      const ox = req.getFloat32(o, true), oy = req.getFloat32(o + 4, true), oz = req.getFloat32(o + 8, true);
      const tFar = req.getFloat32(o + 12, true);
      const dx = req.getFloat32(o + 16, true), dy = req.getFloat32(o + 20, true), dz = req.getFloat32(o + 24, true);
      const h = hitOf(this.world, [ox, oy, oz], [ox + dx * tFar, oy + dy * tFar, oz + dz * tFar], req.getUint32(o + 28, true));
      if (!h) continue;
      const t = h.distance ?? Math.hypot(h.position[0] - ox, h.position[1] - oy, h.position[2] - oz);
      res.setFloat32(o, h.position[0], true); res.setFloat32(o + 4, h.position[1], true); res.setFloat32(o + 8, h.position[2], true);
      res.setFloat32(o + 12, Math.max(t, 1e-6), true);
      res.setFloat32(o + 16, h.normal[0], true); res.setFloat32(o + 20, h.normal[1], true); res.setFloat32(o + 24, h.normal[2], true);
    }
    this.traced = n;
    cnt[0] = 0; cnt[1] = 0; cnt[2] = 0;
    const want = this.wantedCapacity();
    if (want > this.capacity) this.ensure(want);
  }

  cpu() {
    return null;
  }

  gpu(abiDI, bind) {
    for (const f of abiDI.fields) {
      if (!f.bound) continue;
      switch (f.name) {
        case "SystemLWCTile": setConstField(bind, f, F3()); break;
        case "MaxRayTraceCount": setConstField(bind, f, Uint32Array.of(this.capacity)); break;
        case "RayRequests": setResourceField(bind, f, this.requests); break;
        case "IntersectionResults": setResourceField(bind, f, this.results); break;
        case "RayTraceCounts": setResourceField(bind, f, this.counts); break;
        case "RayRequestsOffset": case "IntersectionResultsOffset": case "RayTraceCountsOffset":
          setConstField(bind, f, Uint32Array.of(0)); break;
        default:
          this.unsupported.push(f.name);
          if (f.kind === "R") setResourceField(bind, f, emptyBuffer("uint"));
      }
    }
  }
}
