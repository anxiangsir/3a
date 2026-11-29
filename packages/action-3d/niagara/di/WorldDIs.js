// WorldDIs.js — world-facing Niagara data interfaces (UE5.0 semantics) for the browser Niagara emulator.
//
//   import { WorldDataInterfaces } from ".../niagara/di/WorldDIs.js";
//   // merged by the integrator with the other <Group>DataInterfaces maps and handed to the core
//
// Classes: NiagaraDataInterfaceSkeletalMesh (WorldSkeletalMesh.js), NiagaraDataInterfaceStaticMesh (WorldStaticMesh.js),
// NiagaraDataInterfaceCollisionQuery, NiagaraDataInterfaceAsyncGpuTrace, NiagaraDataInterfaceGBuffer (WorldCollision.js).
// The world they read is the WorldAdapter documented in WorldAdapter.js (test double: createTestWorld()).
//
// DI contract as used here (refinements of the shared contract, all backward compatible):
//  - create(def, scope): a DI bound through a User parameter is recognised by the first of def.parameterName,
//    scope.parameterName, def.vmName, def.name that starts with "User." (the script's dataInterfaces[k].name is e.g.
//    "User.GS_EfxSelfSkeletalMesh"); that name is passed to world.skeletalMesh(ref) as ref.parameterName.
//  - inst.gpu(abiDI, bind, frame): bind.setConst(field, value) receives a TYPED ARRAY (Int32Array / Uint32Array /
//    Float32Array) whose bytes are the parameter value (float4x4 = 16 floats, rows = FMatrix rows). Resources are in the
//    DxbcToJs env format (WorldGpu.js helpers). When bind.shader (the ABI shader) is present, CollisionQuery / GBuffer
//    also bind the shader's View / SceneTexturesStruct resource-table entries via bind.setResource({reg, base: slot}, res);
//    bindWorldResourceTable(shader, bind, world, frame) does the same for shaders without such a DI.
//  - Random functions (RandomTriangle, RandomBone, …) honour FNiagaraRandInfo: Seed3 == -1 uses ctx.random (the VM's
//    FRandomStream), otherwise UE's counter hash with ctx.randCounters[instance]++ — the core may assign a zeroed
//    Int32Array to ctx.randCounters before each run (UE resets them per execution); missing, one is created and kept.
//  - inst.unsupported: names of bound GPU fields the instance could not fill (diagnostics).
//
// Coverage over the B1 data (2,789 raw systems, 14,344 GPU scripts; regenerate with
// `node extract/tools/b1vfx_diworld_coverage.mjs` in wukong-all → extract/artifacts/vfx2/diworld/coverage.{json,md}):
// every (class, VM function) and every bound (class, ABI field) that occurs is implemented; see coverage.md
// (2026-11-29: 30/30 VM functions, 3,584 call sites; 63/63 bound GPU fields; 5/5 View / SceneTexturesStruct entries).

import { SkeletalMeshDI } from "./WorldSkeletalMesh.js";
import { StaticMeshDI } from "./WorldStaticMesh.js";
import { AsyncGpuTraceDI, CollisionQueryDI, GBufferDI, bindWorldResourceTable } from "./WorldCollision.js";

export const WorldDataInterfaces = {
  NiagaraDataInterfaceSkeletalMesh: SkeletalMeshDI,
  NiagaraDataInterfaceStaticMesh: StaticMeshDI,
  NiagaraDataInterfaceCollisionQuery: CollisionQueryDI,
  NiagaraDataInterfaceAsyncGpuTrace: AsyncGpuTraceDI,
  NiagaraDataInterfaceGBuffer: GBufferDI,
};

export { bindWorldResourceTable };
export { SkeletalMeshDI, StaticMeshDI, CollisionQueryDI, AsyncGpuTraceDI, GBufferDI };
export { TriangleBvh, arenaCollisionToUE, createMeshCollision, parseArenaCollisionBin } from "./WorldBvh.js";
export { GlobalDistanceField, loadGdf } from "./WorldGdf.js";
export {
  createTestWorld, createVfxMeshLibrary, deviceZFromSceneDepth, sceneTexturesFromLinearDepth, skeletalMeshSourceFromThree,
  staticMeshAssetFromGlb, threeMatrixToUE,
} from "./WorldAdapter.js";
