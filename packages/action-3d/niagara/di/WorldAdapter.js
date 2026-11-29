// WorldAdapter.js — the WorldAdapter contract of the world data interfaces (WorldDIs.js), a test double, and helpers
// that build adapter objects from three.js scenes and the exported VFX meshes.
//
// =====================================================================================================================
//  WorldAdapter (plain object supplied by the integrator as scope.world; every method optional)
// =====================================================================================================================
//  Space: UE world, cm, UE axes (X fwd, Y right, Z up). three.js world = (X, Z, Y) / 100 of UE world.
//  Matrices are FMatrix row-major / row-vector (WorldMath.js), quaternions [x, y, z, w], FTransform
//  {translation, rotation, scale}.
//
//  skeletalMesh(ref) -> SkeletalMeshSource | null
//    ref = {kind: "SkeletalMesh", systemKey, emitter, diName, parameterName ("User.GS_EfxSelfSkeletalMesh" … or null),
//           sourceMode ("Default" | "Source" | "AttachParent"), source (raw props.Source), owner (system.ownerUE), def}
//    Called once per DI instance. B1 binds the owner character's mesh to the User DIs (User.GS_EfxSelfSkeletalMesh,
//    User.SkeltalMesh_Skin, User.SKM, User.Skeletal Mesh …) and uses AttachParent everywhere else: return the mesh of
//    the actor the effect is attached to. Return null when there is none (the DI then reports "no mesh" like UE).
//    SkeletalMeshSource = {
//      asset: SkeletalMeshAsset              static, identity is the cache key (share it between sources)
//      componentTransform: FTransform         component-to-world, read every tick
//      bonePose: Float32Array(10 * numBones)  component-space bone transforms [tx,ty,tz, qx,qy,qz,qw, sx,sy,sz], read
//                                             every tick (the DI keeps the previous tick's copy for velocities)
//      update?(frame)                         called once per tick before reading (refresh the two fields above)
//      filteredSocketsOverride?: string[]     replaces props.FilteredSockets (B1's OverrideSKMSockets notify property)
//    }
//    SkeletalMeshAsset = {
//      positions: Float32Array(3V)            reference pose, component space
//      indices: Uint32Array(3T)
//      tangentX?: Float32Array(3V), tangentZ?: Float32Array(4V)  (TangentZ.w = binormal sign, UE convention);
//      normals?: Float32Array(3V)             used when tangents are absent
//      uvs?: Float32Array[]                   2V per UV set
//      colors?: Uint8Array(4V)                FColor R, G, B, A
//      sections?: [{firstIndex, numTriangles}]
//      skinIndices?: Uint16Array(K·V), skinWeights?: Float32Array|Uint8Array(K·V), influences: K
//      bones: [{name, parent}]                reference skeleton order (parent -1 = root)
//      invBindMatrices: Float64Array(16·B)    inverse reference component-space matrix per bone (row-vector)
//      sockets?: [{name, bone (name|index), translation, rotation, scale}]  relative to the bone (USkeletalMeshSocket)
//      samplingRegions?: {[name]: Int32Array} triangle lists of the asset's sampling regions
//      uniformSampling?: boolean              LOD supports area-weighted (uniformly distributed) sampling
//    }
//
//  staticMesh(ref) -> StaticMeshSource | null
//    ref = {kind: "StaticMesh", systemKey, emitter, diName, mesh (props.DefaultMesh {path, name}), sourceMode, owner, def}
//    StaticMeshSource = {asset: StaticMeshAsset (= SkeletalMeshAsset without skinning), componentTransform?, update?}
//    No componentTransform: the mesh rides on the system owner (ENDIStaticMesh_SourceMode::DefaultMeshOnly).
//    The 22 DI meshes are exported with full attributes: extract/artifacts/vfx2/meshes/index.json + glb/ ->
//    staticMeshAssetFromGlb() / createVfxMeshLibrary() below.
//
//  raycastUE(start[3], end[3], {channel}) -> null | {position[3], normal[3], distance?, insideMesh?, friction?,
//                                                   restitution?, surfaceType?}
//    Line trace (ECollisionChannel `channel`); used by CollisionQuery CPU queries and AsyncGpuTrace. Reference:
//    createMeshCollision(new TriangleBvh(...)) in WorldBvh.js over the arena collision.bin.
//
//  globalDistanceField() -> GlobalDistanceField (WorldGdf.js) | null        preferred: loadGdf(baked file)
//  signedDistanceUE(p[3], maxDist) -> number + gdfOptions?                   fallback: the GDF is built at first use
//    The baked files: node extract/tools/b1vfx_gdf_bake.mjs <arenaDir> (wukong-all) ->
//    extract/artifacts/vfx2/diworld/<arenaId>.gdf.bin.
//
//  sceneTextures(frame) -> null | {width, height, deviceZ: Float32Array(W·H), worldNormal?: Float32Array(3·W·H),
//                                  gbufferB?: Float32Array(4·W·H)}
//    Rows top to bottom (D3D texture order: uv.y = 0.5 - 0.5 · ndc.y). deviceZ is UE reversed-Z of the SAME camera the
//    core writes into the View uniform buffer: the depth-collision shaders reconstruct points with
//    View.ScreenPositionScaleBias, InvDeviceZToWorldZTransform, ScreenToRelativeWorld / TranslatedWorldToClip,
//    RelativePreViewTranslation, ViewTilePosition / MatrixTilePosition (0). With UE's infinite reversed projection
//    (InvDeviceZToWorldZTransform = (0, 0, 1 / near, 0)) deviceZ = near / sceneDepth: deviceZFromSceneDepth().
//    worldNormal is UE world space (GBufferA = normal · 0.5 + 0.5 is derived here).
// =====================================================================================================================

import { TriangleBvh, createMeshCollision } from "./WorldBvh.js";
import { composeTransforms, invertMatrix, matrixToQuat } from "./WorldMath.js";
import { GlobalDistanceField } from "./WorldGdf.js";

/** UE device Z (reversed, infinite far plane) of a scene depth (both cm). */
export function deviceZFromSceneDepth(sceneDepth, near) {
  return sceneDepth > 0 ? near / sceneDepth : 0;
}

/**
 * Scene textures from a linear view-depth buffer in metres (e.g. read back from a three.js depth pass after
 * linearisation). flipY: rows come bottom-up (WebGL readPixels).
 */
export function sceneTexturesFromLinearDepth({ width, height, depthMeters, nearMeters, worldNormalThree = null, flipY = true }) {
  const deviceZ = new Float32Array(width * height);
  const worldNormal = worldNormalThree ? new Float32Array(width * height * 3) : null;
  for (let y = 0; y < height; y++) {
    const sy = flipY ? height - 1 - y : y;
    for (let x = 0; x < width; x++) {
      const i = y * width + x, s = sy * width + x;
      deviceZ[i] = deviceZFromSceneDepth(depthMeters[s] * 100, nearMeters * 100);
      if (worldNormal) {
        worldNormal[i * 3] = worldNormalThree[s * 3];
        worldNormal[i * 3 + 1] = worldNormalThree[s * 3 + 2];
        worldNormal[i * 3 + 2] = worldNormalThree[s * 3 + 1];
      }
    }
  }
  return { width, height, deviceZ, worldNormal };
}

// ---------------------------------------------------------------------------------------------------------------------
// three.js <-> UE

/** Column-vector three.js Matrix4 elements (column-major, metres, Y up) -> UE row-vector FMatrix (cm, Z up). */
export function threeMatrixToUE(e, out = new Float64Array(16)) {
  // A (column-vector, three) -> C A C^-1 with C: (x, y, z) -> (100x, 100z, 100y); then transpose for row vectors.
  const A = (r, c) => e[c * 4 + r];
  const P = [0, 2, 1]; // UE axis i <- three axis P[i]
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) out[c * 4 + r] = A(P[r], P[c]); // rotation/scale block, transposed
    out[12 + r] = A(P[r], 3) * 100; // translation row
    out[r * 4 + 3] = 0;
  }
  out[15] = 1;
  return out;
}

/** Decompose a UE row-vector matrix into an FTransform. */
export function matrixToTransform(m) {
  const sx = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]);
  return { translation: [m[12], m[13], m[14]], rotation: Array.from(matrixToQuat(m)), scale: [sx, sy, sz] };
}

/**
 * SkeletalMeshSource over a three.js SkinnedMesh (duck-typed: geometry.attributes, skeleton.bones/boneInverses,
 * bindMatrix, bindMatrixInverse, matrixWorld; bones' matrixWorld must be current when update() runs).
 * Component space = the SkinnedMesh's space; skin matrix_i = bindMatrixInverse · boneWorld_i · boneInverse_i · bindMatrix
 * exactly as three.js skins, conjugated into UE axes.
 * opts.sockets: [{name, bone, translation, rotation, scale}] in UE units, or opts.socketObjects {name: Object3D child of a bone}.
 */
export function skeletalMeshSourceFromThree(mesh, { sockets = null, socketObjects = null, sections = null, uniformSampling = false, samplingRegions = null } = {}) {
  const g = mesh.geometry, at = g.attributes;
  const V = at.position.count;
  const get = (a, i, c) => (c === 0 ? a.getX(i) : c === 1 ? a.getY(i) : c === 2 ? a.getZ(i) : a.getW(i));
  const positions = new Float32Array(V * 3), normals = at.normal ? new Float32Array(V * 3) : null;
  const tangentX = at.tangent && at.normal ? new Float32Array(V * 3) : null, tangentZ = tangentX ? new Float32Array(V * 4) : null;
  for (let v = 0; v < V; v++) {
    positions[v * 3] = get(at.position, v, 0) * 100; positions[v * 3 + 1] = get(at.position, v, 2) * 100; positions[v * 3 + 2] = get(at.position, v, 1) * 100;
    if (normals) { normals[v * 3] = get(at.normal, v, 0); normals[v * 3 + 1] = get(at.normal, v, 2); normals[v * 3 + 2] = get(at.normal, v, 1); }
    if (tangentX) {
      tangentX[v * 3] = get(at.tangent, v, 0); tangentX[v * 3 + 1] = get(at.tangent, v, 2); tangentX[v * 3 + 2] = get(at.tangent, v, 1);
      tangentZ.set([normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2], get(at.tangent, v, 3) > 0 ? -1 : 1], v * 4); // axis swap flips handedness
    }
  }
  const indices = g.index ? Uint32Array.from(g.index.array) : Uint32Array.from({ length: V }, (_, i) => i);
  const uvs = [];
  for (let k = 0; at[k === 0 ? "uv" : `uv${k}`]; k++) {
    const a = at[k === 0 ? "uv" : `uv${k}`], u = new Float32Array(V * 2);
    for (let v = 0; v < V; v++) { u[v * 2] = a.getX(v); u[v * 2 + 1] = a.getY(v); }
    uvs.push(u);
  }
  let colors = null;
  if (at.color) {
    colors = new Uint8Array(V * 4);
    for (let v = 0; v < V; v++) for (let c = 0; c < 4; c++) colors[v * 4 + c] = c < at.color.itemSize ? Math.round(Math.min(Math.max(get(at.color, v, c), 0), 1) * 255) : 255;
  }
  const bones = mesh.skeleton.bones;
  const index = new Map(bones.map((b, i) => [b, i]));
  const K = at.skinIndex ? at.skinIndex.itemSize : 0;
  const skinIndices = K ? new Uint16Array(V * K) : null, skinWeights = K ? new Float32Array(V * K) : null;
  for (let v = 0; v < V && K; v++) for (let k = 0; k < K; k++) { skinIndices[v * K + k] = get(at.skinIndex, v, k); skinWeights[v * K + k] = get(at.skinWeight, v, k); }
  const bindM = mesh.bindMatrix.elements;
  const invBindMatrices = new Float64Array(16 * bones.length);
  bones.forEach((b, i) => threeMatrixToUE(mul4(mesh.skeleton.boneInverses[i].elements, bindM), invBindMatrices.subarray(i * 16, i * 16 + 16)));
  const asset = {
    positions, indices, normals, tangentX, tangentZ, uvs, colors, sections, uniformSampling, samplingRegions,
    skinIndices, skinWeights, influences: K,
    bones: bones.map((b) => ({ name: b.name, parent: index.has(b.parent) ? index.get(b.parent) : -1 })),
    invBindMatrices, sockets: sockets ? sockets.slice() : [],
  };
  if (socketObjects) {
    for (const [name, obj] of Object.entries(socketObjects)) {
      let p = obj.parent;
      while (p && !index.has(p)) p = p.parent;
      if (!p) continue;
      const rel = threeMatrixToUE(mul4(invert4(p.matrixWorld.elements), obj.matrixWorld.elements));
      asset.sockets.push({ name, bone: index.get(p), ...matrixToTransform(rel) });
    }
  }
  const source = {
    asset,
    componentTransform: { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    bonePose: new Float32Array(10 * bones.length),
    update() {
      source.componentTransform = matrixToTransform(threeMatrixToUE(mesh.matrixWorld.elements));
      const bmi = mesh.bindMatrixInverse.elements;
      const m = new Float64Array(16);
      bones.forEach((b, i) => {
        threeMatrixToUE(mul4(bmi, b.matrixWorld.elements), m);
        const t = matrixToTransform(m);
        source.bonePose.set([...t.translation, ...t.rotation, ...t.scale], i * 10);
      });
    },
  };
  source.update();
  return source;
}

function mul4(a, b) {
  // column-major a · b
  const r = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + rr] * b[c * 4 + k];
    r[c * 4 + rr] = s;
  }
  return r;
}

function invert4(e) {
  // column-major inverse == transpose(inverse(transpose)) — invertMatrix is layout agnostic
  return invertMatrix(Float64Array.from(e));
}

// ---------------------------------------------------------------------------------------------------------------------
// Exported VFX meshes (extract/B1VfxAssets vfxmeshes: position = (ueX, ueZ, ueY) / 100, TANGENT.w = -TangentZ.w sign,
// COLOR_0 = FColor / 255, one primitive per section)

/** Parse one of artifacts/vfx2/meshes/glb/*.glb into a StaticMeshAsset (UE cm). */
export function staticMeshAssetFromGlb(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a glb");
  let o = 12, json = null, bin = null;
  while (o < bytes.length) {
    const len = dv.getUint32(o, true), type = dv.getUint32(o + 4, true);
    const chunk = bytes.subarray(o + 8, o + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
    else if (type === 0x004e4942) bin = chunk;
    o += 8 + len;
  }
  const read = (ai) => {
    const a = json.accessors[ai], bv = json.bufferViews[a.bufferView];
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
    const size = { 5126: 4, 5125: 4, 5123: 2, 5121: 1, 5122: 2, 5120: 1 }[a.componentType];
    const stride = bv.byteStride || n * size, base = (bv.byteOffset || 0) + (a.byteOffset || 0);
    const d = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const out = new Float64Array(a.count * n);
    for (let i = 0; i < a.count; i++) for (let c = 0; c < n; c++) {
      const p = base + i * stride + c * size;
      let v = a.componentType === 5126 ? d.getFloat32(p, true) : a.componentType === 5125 ? d.getUint32(p, true) : a.componentType === 5123 ? d.getUint16(p, true) : a.componentType === 5121 ? d.getUint8(p) : a.componentType === 5122 ? d.getInt16(p, true) : d.getInt8(p);
      if (a.normalized) v /= a.componentType === 5121 ? 255 : a.componentType === 5123 ? 65535 : a.componentType === 5120 ? 127 : 32767;
      out[i * n + c] = v;
    }
    return out;
  };
  const prims = json.meshes[0].primitives;
  const pos = [], nrm = [], tx = [], tz = [], uv = [], col = [], idx = [], sections = [];
  let hasColor = prims.every((p) => p.attributes.COLOR_0 !== undefined);
  const numUV = Math.min(...prims.map((p) => Object.keys(p.attributes).filter((k) => k.startsWith("TEXCOORD_")).length));
  for (let s = 0; s < numUV; s++) uv.push([]);
  const seen = new Map(); // shared POSITION accessor -> base vertex
  for (const p of prims) {
    let baseV = seen.get(p.attributes.POSITION);
    if (baseV === undefined) {
      baseV = pos.length / 3;
      seen.set(p.attributes.POSITION, baseV);
      const P = read(p.attributes.POSITION), N = p.attributes.NORMAL !== undefined ? read(p.attributes.NORMAL) : null, Tn = p.attributes.TANGENT !== undefined ? read(p.attributes.TANGENT) : null;
      const n = P.length / 3;
      for (let v = 0; v < n; v++) {
        pos.push(P[v * 3] * 100, P[v * 3 + 2] * 100, P[v * 3 + 1] * 100);
        const nn = N ? [N[v * 3], N[v * 3 + 2], N[v * 3 + 1]] : [0, 0, 1];
        nrm.push(...nn);
        if (Tn) { tx.push(Tn[v * 4], Tn[v * 4 + 2], Tn[v * 4 + 1]); tz.push(...nn, Tn[v * 4 + 3] > 0 ? -1 : 1); }
      }
      for (let s = 0; s < numUV; s++) { const U = read(p.attributes[`TEXCOORD_${s}`]); for (const x of U) uv[s].push(x); }
      if (hasColor) { const C = read(p.attributes.COLOR_0); const cn = C.length / n; for (let v = 0; v < n; v++) for (let c = 0; c < 4; c++) col.push(c < cn ? Math.round(C[v * cn + c] * 255) : 255); }
    }
    const I = p.indices !== undefined ? read(p.indices) : null;
    const firstIndex = idx.length;
    if (I) for (const i of I) idx.push(i + baseV);
    sections.push({ firstIndex, numTriangles: (idx.length - firstIndex) / 3 });
  }
  const V = pos.length / 3;
  return {
    positions: Float32Array.from(pos), indices: Uint32Array.from(idx), normals: Float32Array.from(nrm),
    tangentX: tx.length === V * 3 ? Float32Array.from(tx) : null, tangentZ: tz.length === V * 4 ? Float32Array.from(tz) : null,
    uvs: uv.map((u) => Float32Array.from(u)), colors: hasColor ? Uint8Array.from(col) : null, sections, bones: [],
  };
}

/**
 * VFX mesh library over meshes/index.json: await preload(paths) (fetchBytes(relativeFile) -> ArrayBuffer), then
 * get(path) -> StaticMeshAsset | null. staticMeshResolver() returns a world.staticMesh implementation.
 */
export function createVfxMeshLibrary(index, fetchBytes) {
  const assets = new Map();
  const key = (p) => String(p || "").replace(/\.[^/.]*$/, "");
  return {
    async preload(paths) {
      for (const p of paths) {
        const k = key(p);
        if (assets.has(k) || !index.meshes[k]) continue;
        assets.set(k, staticMeshAssetFromGlb(await fetchBytes(index.meshes[k].file)));
      }
    },
    get(path) {
      return assets.get(key(path)) || null;
    },
    staticMeshResolver() {
      return (ref) => {
        const a = ref.mesh && assets.get(key(ref.mesh.path));
        return a ? { asset: a } : null;
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Test double

/**
 * WorldAdapter test double. Every option left undefined gets a default (null disables it):
 *   skeletalMesh  testCharacterSource(ref): an animated 6-bone cylinder "character" on the system owner, sockets
 *                 FX_weapontrail_01..12 (hand_r), FX_eye01/03 (head)
 *   staticMesh    a 100 cm box (one section)
 *   triangles     ground plane z = 0 (raycastUE through the reference BVH)
 *   gdf           GDF of the ground plane (built once per process)
 *   sceneTextures analytic depth / normal of the ground plane for frame.camera (64 x 36)
 * Records every adapter call in `calls`.
 */
export function createTestWorld({ skeletalMesh, staticMesh, triangles, gdf, sceneTextures } = {}) {
  const calls = [];
  // B1's notifies override the filtered sockets of User.GS_EfxSelfSkeletalMesh (OverrideSKMSockets): imitate one
  if (skeletalMesh === undefined) skeletalMesh = (ref) => Object.assign(testCharacterSource(ref.owner), ref.parameterName === "User.GS_EfxSelfSkeletalMesh" ? { filteredSocketsOverride: TRAIL_SOCKETS } : {});
  if (staticMesh === undefined) staticMesh = { asset: testBoxAsset() };
  if (triangles === undefined) triangles = { positions: Float32Array.of(-1e6, -1e6, 0, 1e6, -1e6, 0, 1e6, 1e6, 0, -1e6, 1e6, 0), indices: Uint32Array.of(0, 1, 2, 0, 2, 3) };
  if (gdf === undefined) gdf = groundGdf();
  if (sceneTextures === undefined) sceneTextures = groundSceneTextures;
  const collision = triangles ? createMeshCollision(new TriangleBvh(triangles.positions, triangles.indices, { flipWinding: triangles.flipWinding ?? false })) : null;
  return {
    calls,
    collision,
    skeletalMesh(ref) { calls.push(["skeletalMesh", ref.parameterName || ref.sourceMode]); return typeof skeletalMesh === "function" ? skeletalMesh(ref) : skeletalMesh; },
    staticMesh(ref) { calls.push(["staticMesh", ref.mesh && ref.mesh.path]); return typeof staticMesh === "function" ? staticMesh(ref) : staticMesh; },
    raycastUE(start, end, opts) { calls.push(["raycastUE"]); return collision ? collision.raycastUE(start, end, opts) : null; },
    globalDistanceField() { return gdf; },
    sceneTextures(frame) { return typeof sceneTextures === "function" ? sceneTextures(frame) : sceneTextures; },
  };
}

const TRAIL_SOCKETS = Array.from({ length: 12 }, (_, i) => `FX_weapontrail_${String(i + 1).padStart(2, "0")}`);

let groundGdfCache = null;
function groundGdf() {
  if (!groundGdfCache) groundGdfCache = new GlobalDistanceField({ center: [0, 0, 0] }).build({ signedDistance: (x, y, z) => z });
  return groundGdfCache;
}

/** Device Z / normal of the plane z = 0 seen from frame.camera (UE infinite reversed-Z, near = camera.near). */
function groundSceneTextures(frame) {
  const cam = frame && frame.camera;
  if (!cam) return null;
  const W = 64, H = 36;
  const f = norm(cam.forwardUE), u0 = cam.upUE || [0, 0, 1];
  const r = norm(cross(u0, f)), u = cross(f, r);
  const ty = Math.tan(((cam.fovDeg || 60) * Math.PI) / 360), tx = ty * (cam.aspect || 16 / 9);
  const deviceZ = new Float32Array(W * H), worldNormal = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const nx = ((x + 0.5) / W) * 2 - 1, ny = 1 - ((y + 0.5) / H) * 2;
    const d = [0, 1, 2].map((k) => f[k] + nx * tx * r[k] + ny * ty * u[k]); // forward component 1: t = scene depth
    const i = y * W + x;
    worldNormal[i * 3 + 2] = 1;
    const t = d[2] < 0 ? -cam.positionUE[2] / d[2] : -1;
    deviceZ[i] = t > 0 ? deviceZFromSceneDepth(t, cam.near || 10) : 0;
  }
  return { width: W, height: H, deviceZ, worldNormal };
}

function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

function testBoxAsset() {
  const s = 50, P = [], I = [];
  const quad = (a, b, c, d) => { const o = P.length / 3; P.push(...a, ...b, ...c, ...d); I.push(o, o + 1, o + 2, o, o + 2, o + 3); };
  quad([-s, -s, s], [s, -s, s], [s, s, s], [-s, s, s]); quad([-s, s, -s], [s, s, -s], [s, -s, -s], [-s, -s, -s]);
  quad([s, -s, -s], [s, s, -s], [s, s, s], [s, -s, s]); quad([-s, -s, s], [-s, s, s], [-s, s, -s], [-s, -s, -s]);
  quad([-s, s, -s], [-s, s, s], [s, s, s], [s, s, -s]); quad([s, -s, -s], [s, -s, s], [-s, -s, s], [-s, -s, -s]);
  const uv = [];
  for (let i = 0; i < P.length / 12; i++) uv.push(0, 0, 1, 0, 1, 1, 0, 1);
  return { positions: Float32Array.from(P), indices: Uint32Array.from(I), uvs: [Float32Array.from(uv)], colors: new Uint8Array((P.length / 3) * 4).fill(255), bones: [] };
}

// test character: bone (name, parent, reference position in component space)
const CHAR_BONES = [["root", -1, [0, 0, 0]], ["pelvis", 0, [0, 0, 90]], ["spine_01", 1, [0, 0, 130]], ["head", 2, [0, 0, 170]], ["hand_l", 2, [0, -50, 140]], ["hand_r", 2, [0, 50, 140]]];
let charAsset = null;
function testCharacterAsset() {
  if (charAsset) return charAsset;
  const seg = 12, rings = 10, R = 25, Hgt = 180;
  const P = [], I = [], uv = [], si = [], sw = [];
  for (let j = 0; j <= rings; j++) for (let k = 0; k < seg; k++) {
    const a = (k / seg) * Math.PI * 2, z = (j / rings) * Hgt;
    P.push(Math.cos(a) * R, Math.sin(a) * R, z);
    uv.push(k / seg, 1 - j / rings);
    // two influences by height: pelvis (<= 110) / spine (110..155) / head
    const b0 = z < 110 ? 1 : z < 155 ? 2 : 3, b1 = Math.min(b0 + 1, 3);
    const lo = b0 === 1 ? 0 : b0 === 2 ? 110 : 155, hi = b0 === 1 ? 110 : b0 === 2 ? 155 : 181;
    const w = b0 === b1 ? 1 : 1 - Math.max(0, (z - lo) / (hi - lo) - 0.5);
    si.push(b0, b1); sw.push(w, 1 - w);
  }
  for (let j = 0; j < rings; j++) for (let k = 0; k < seg; k++) {
    const a = j * seg + k, b = j * seg + ((k + 1) % seg), c = a + seg, d = b + seg;
    I.push(a, b, d, a, d, c);
  }
  const inv = new Float64Array(16 * CHAR_BONES.length);
  CHAR_BONES.forEach(([, , p], i) => { inv[i * 16] = inv[i * 16 + 5] = inv[i * 16 + 10] = inv[i * 16 + 15] = 1; inv[i * 16 + 12] = -p[0]; inv[i * 16 + 13] = -p[1]; inv[i * 16 + 14] = -p[2]; });
  const sockets = [];
  for (let i = 1; i <= 12; i++) sockets.push({ name: `FX_weapontrail_${String(i).padStart(2, "0")}`, bone: "hand_r", translation: [i * 10, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
  sockets.push({ name: "FX_eye01", bone: "head", translation: [12, -4, 5], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
  sockets.push({ name: "FX_eye03", bone: "head", translation: [12, 4, 5], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
  charAsset = {
    positions: Float32Array.from(P), indices: Uint32Array.from(I), uvs: [Float32Array.from(uv)],
    colors: Uint8Array.from({ length: (P.length / 3) * 4 }, (_, i) => (i % 4 === 3 ? 255 : 200)),
    skinIndices: Uint16Array.from(si), skinWeights: Float32Array.from(sw), influences: 2,
    bones: CHAR_BONES.map(([name, parent]) => ({ name, parent })), invBindMatrices: inv, sockets, uniformSampling: true,
  };
  return charAsset;
}

/** Animated test character on `owner` ({position, rotation, scale} UE) — spine twist and right-arm swing over time. */
export function testCharacterSource(owner = null) {
  const B = CHAR_BONES.length;
  const src = {
    asset: testCharacterAsset(),
    componentTransform: { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    bonePose: new Float32Array(10 * B),
    update(frame) {
      const t = frame ? frame.time || 0 : 0;
      if (owner) src.componentTransform = { translation: [...(owner.position || [0, 0, 0])], rotation: [...(owner.rotation || [0, 0, 0, 1])], scale: [...(owner.scale || [1, 1, 1])] };
      const local = CHAR_BONES.map(([, parent, p]) => ({ translation: parent < 0 ? p : p.map((v, k) => v - CHAR_BONES[parent][2][k]), rotation: [0, 0, 0, 1], scale: [1, 1, 1] }));
      const yaw = 0.35 * Math.sin(t), swing = 1.0 * Math.sin(2 * t);
      local[2].rotation = [0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)];
      local[5].rotation = [0, Math.sin(swing / 2), 0, Math.cos(swing / 2)];
      const cs = [];
      CHAR_BONES.forEach(([, parent], i) => {
        cs[i] = parent < 0 ? local[i] : composeTransforms(local[i], cs[parent]);
        src.bonePose.set([...cs[i].translation, ...cs[i].rotation, ...cs[i].scale], i * 10);
      });
    },
  };
  src.update(null);
  return src;
}
