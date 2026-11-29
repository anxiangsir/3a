// 3D skeletal action combat runtime built on Three.js and three-mesh-bvh.
export { TAU, DEG, wrapAngle, curveAt, pointInBoxMarker, arenaYawToActorYaw, hFovToVFovDeg } from "./math.js";
export { Stage } from "./Stage.js";
export { OrbitCamera, OrbitCamera as OrbitCam } from "./OrbitCamera.js";
export { CollisionWorld, CapsuleController, parseCollisionBinary } from "./CollisionWorld.js";
export { HeightfieldGrid } from "./HeightfieldGrid.js";
export { Animator, Character, targetMoveScale, normalizeClipMeta } from "./Animator.js";
export { PackedMotionBank, CrossfadeClock, DualClipBlender } from "./PackedMotionBank.js";
export { LocoMatcher } from "./LocoMatcher.js";
export { PlayerLocomotion } from "./PlayerLocomotion.js";
export { HitTracker, BladeSweepTracker, segmentDistance, hurtCapsule, blockMove, segSegDist2 } from "./HitSweep.js";
export { PoiseMeter, resolveShieldGuard } from "./PoiseGuard.js";
export { computeDamage } from "./DamagePipeline.js";
export { sampleDonutPoints, pickStrafePoint, pickCameraFrontPoint } from "./EqsSampler.js";
export { BehaviorTree, findBtService } from "./BehaviorTree.js";
export { CbgRunner } from "./CbgRunner.js";
export { MaterialFx, patchFxMaterial, makeFxUniforms } from "./MaterialFx.js";
export { Ghosts, ScreenPass, Arcs, FlashLights, lutAt, installUnitlessFalloff } from "./VfxExtras.js";
export { FlipbookPool, BladeRibbon } from "./FlipbookVfx.js";
export { PostProcessStack, bakeGradientSkyTexture, createLut3DTexture } from "./PostProcessStack.js";
export { VfxSystem, SpriteLayer, Ribbon, ScreenGrab } from "./VfxSystem.js";
export { AudioSystem } from "./AudioSystem.js";
export { SpatialSoundBank, SubtitleTimeline, placeSpatialVoice, panGains, buildSoftKneeCurve } from "./SpatialSoundBank.js";
export { ProjectileSystem } from "./ProjectileSystem.js";
export { Actor } from "./Actor.js";
export { PlayerBrain } from "./PlayerBrain.js";
export { AIBrain, inferLocomotionClips } from "./AIBrain.js";
export { CombatWorld } from "./CombatWorld.js";
export { Action3DEngine } from "./Action3DEngine.js";
export {
  BIOME_THEMES,
  ProceduralArenaBuilder,
  EncounterProgressStore,
  EncounterDirector,
  disposeObject3D,
  frameBossDuel,
} from "./EncounterDirector.js";
export {
  HitCountArmorPlugin,
  DirectionalBlockPlugin,
  StealthStepPlugin,
  PhaseTransitionPlugin,
  PartnerEnragePlugin,
  buffIdsWithStates,
  createBuffStateMechanics,
} from "./BossMechanicsPlugins.js";
export { ChunkStreamer } from "./ChunkStreamer.js";
export { ObbSpatialGrid } from "./ObbSpatialGrid.js";
export { GEOPACK_MAGIC, encodeGeometryPack, parseGeometryPack } from "./GeometryPack.js";
export { AsyncTexturePool } from "./AsyncTexturePool.js";
export { StaticBatchGroup } from "./StaticBatchGroup.js";
export { CrowdLodScheduler } from "./CrowdLodScheduler.js";
export {
  BuffStack,
  SkillSlotManager,
  StanceFocusController,
  FormSwapController,
  SummonManager,
  sumBuffTableAttr,
  isSkillAllowedInWindow,
  saveVitals,
  loadVitals,
  swapActorForm,
} from "./ActionRpgPlugins.js";
export { GrappleGliderController, findSolidLandingNear } from "./OpenWorldTraversal.js";
export { MountController, ArcadeVehicleController, setBoneAxisDelta } from "./MountVehicleController.js";
export { applySkeletonClip, AclClipPlayer, BoneChainPhysics, CharacterSwitcher } from "./SkeletonRigTools.js";
export { InstancedScatter, createSeededRng, createGrassClusterGeometry } from "./InstancedScatter.js";
export { SKY_PRESETS, createSkyDome, buildProceduralEnvMap, TimeOfDayController } from "./ProceduralSkyEnv.js";
export { SkylineBackdrop, SmashablePropPool, TrafficSplineSystem } from "./OpenWorldWorldFx.js";
export {
  ShallowWater,
  FreshBlood,
  PoolReflection,
  BloodPool,
  DeferredBloodStains,
  SkinnedBodyBlood,
  patchBloodWaterShader,
  makeProceduralWaveTexture,
} from "./ShallowBloodPool.js";
// Paper techniques from TODO.md (2025–2026 papers); WebGL2 / CPU implementations with tests in tests/papers/.
export { GpuSceneBVH, GPU_SCENE_BVH_GLSL } from "./GpuSceneBVH.js";
export {
  DivFreeNoiseField,
  BridsonCurlNoiseField,
  DIVFREE_NOISE_GLSL,
  gradientNoise3,
  fbmNoise3,
  hashSeed,
  sphereSdf,
  roundedBoxSdf,
  advectPoints,
  computeIsoValues,
  attachDivFreeFlow,
} from "./DivFreeNoise.js";
export {
  MixwellStrokeList,
  MixwellMarbling,
  MIXWELL_GLSL,
  MIXWELL_PATTERNS,
  MIXWELL_STROKE,
  MIXWELL_MASK_FACTOR,
  MIXWELL_MAX_STEPS,
  mixwellBrushMatrix,
  mixwellVelocity,
  rdSegment,
  rdSegmentRaw,
  rdLine,
  rdNonpareil,
  rdGelGit,
  rdTriWave,
  rdTriWaveComb,
  maxwellDrift1D,
  maxwellDrift1DExact,
  composePeriodicDriftMaps,
  pixelAlignedPeriod,
} from "./MixwellBrush.js";
export { FlipFluid, stflipTemporalKernel } from "./FlipFluid.js";
export { GpuSmoke2D, cpuProjectReference, macDivergence } from "./GpuSmoke2D.js";
export { TetCage, TetCageRaycaster } from "./TetCageRaycaster.js";
export { AlphaMaskDag, ALPHA_MASK_DAG_GLSL, patchAlphaMaskDagMaterial } from "./AlphaMaskDag.js";
export { MergedNodeBVH, MERGED_NODE_BVH_GLSL, MERGED_SCENE_BVH_GLSL, traceMeshBVHTextures, meshBVHTextureBytes } from "./MergedNodeBVH.js";
export { patchGlintMaterial, makeGlintUniforms, GlintNdfReference, GLINT_GLSL } from "./GlintMaterial.js";
export { patchDeformableWaveTexture, makeWaveTextureUniforms, WaveSurfaceMetric, StretchDeformer, WAVE_TEXTURE_GLSL } from "./DeformableWaveTexture.js";
export {
  ParticleFluid,
  ParticleBoundary,
  VolumeMapBoundary,
  SpatialHash,
  spawnFluidSplashes,
  sphKernelW,
  sphKernelDW,
  sphKernelDDW,
} from "./ParticleFluid.js";
export {
  TubeMapBoundary,
  TubeMapGrid,
  TubeMapShape,
  ClosestPointCache,
  BoundaryDensityQuadrature,
  tubeMapBoundaryDensity,
  tubeMapDensityAndDerivative,
  clampTubeCurvature,
  computeMeshCurvatures,
  cubicSplineW,
  createBowlGeometry,
  TUBE_MAP_FACTOR,
  TUBE_MAP_NORMALIZATION,
} from "./TubeMapBoundary.js";
export { HairStrands, HairFiberBCSDF, HairRenderer, HAIR_FIBER_GLSL, HAIR_M2_PRESETS, hairLongitudinalM } from "./HairStrands.js";
export { HairPathReference } from "./HairPathReference.js";
export { VelocityBuffer, applyProjectionJitter, halton, renderWithJitter } from "./VelocityBuffer.js";
export {
  ReSTIRDirectLighting,
  ReSTIRCompositePass,
  ReSTIRGBuffer,
  ManyLightBuffer,
  RESTIR_COMMON_GLSL,
  RESTIR_MAX_SPATIAL_NEIGHBORS,
  createReSTIRTarget,
  createReSTIRCommonUniforms,
  updateReSTIRCommonUniforms,
  createReSTIRPassMaterial,
} from "./ReSTIRDirectLighting.js";
export { ReSTIRGI } from "./ReSTIRGI.js";
export { DdgiProbeVolume, patchDdgiMaterial, DDGI_GLSL, DDGI_PROBE_FRESHMAN, DDGI_PROBE_ACTIVE } from "./DdgiProbeVolume.js";
export { RadianceCacheSH, RADIANCE_CACHE_SH_GLSL } from "./RadianceCacheSH.js";
export {
  DivideAndTruncate,
  DatPlane,
  DatSphere,
  DatCapsule,
  DatTriangleMesh,
  DAT_PLANAR,
  DAT_ISOTROPIC,
  buildEdgesFromTriangles,
  segmentPointDistance,
} from "./DivideAndTruncate.js";
export { BreakableShapeBody, defaultTissue, DEFAULT_TISSUE_PALETTE } from "./BreakableShapeBody.js";
export { VertexBlockDescent, VbdAccelerator, createTetBox, createTetCylinder, extractSurfaceTriangles, signedTetVolume } from "./VertexBlockDescent.js";
export {
  VolumeRaymarcher,
  naiveTransmittance,
  jackknifeTransmittance,
  naiveMisWeight,
  jackknifeMisWeight,
  buildVarianceAwareSegments,
  estimateOpticalDepths1D,
  estimateTransmittance1D,
  computeBrickStatistics,
  sampleDensityTexture,
  bakeSmokeSequence,
  VOLUME_ESTIMATOR_GLSL,
  VOLUME_DENSITY_GLSL,
} from "./VolumeRaymarcher.js";
export {
  GaborFieldVolume,
  GaborKernelMixture,
  generateProceduralCloud,
  generateCloudField,
  fitKernelMixture,
  sampleMaxwell,
  erfApprox,
  scaledComplexErf,
  GABOR_FIELD_GLSL,
} from "./GaborFieldVolume.js";
export { AvbdRigidWorld, DynamicBvhBroadphase, solveSymmetric6x6 } from "./AvbdRigidWorld.js";
export { VbdOgcCloth, createCapeMeshCloth, createRopeChainCloth, solveSymmetric3x3 } from "./VbdOgcCloth.js";
export {
  ConvexPolyhedron3D,
  worldSupportOfBody,
  gjkIntersect3D,
  epaPenetration3D,
  collideConvexGjkEpa,
  clipConvexPolyhedronByPlane,
  shatterConvexVoronoi3D,
} from "./GjkEpaVoronoi.js";
export { AvbdRagdollBridge } from "./AvbdRagdoll.js";
export { ScreenSpaceFluidRenderer } from "./ScreenSpaceFluidWebGL.js";
export {
  GaussianSplatRenderer,
  computeCov3DFromScaleQuat,
  radixSortSplatsBackToFront,
  parseSplatBinaryBuffer,
} from "./GaussianSplatWebGL.js";
export {
  evalSphericalGaussian,
  sgProduct,
  sgInnerProduct,
  sgIrradianceFitted,
  evalAnisotropicSG,
  sgSpecularGgx,
  fitSphericalGaussianProbe,
  SG_GI_GLSL,
  patchParametricRgbvLightmap,
} from "./SphericalGaussianLight.js";
export { FireXCombustion2D } from "./FireXCombustionWebGL.js";
export { FreeSurfaceLbm2D } from "./FreeSurfaceLbmWebGL.js";
export { MpmSandMud3D } from "./MpmSandMud3D.js";
export {
  WaveletFluid2D,
  haarWaveletForward2D,
  haarWaveletInverse2D,
} from "./WaveletFluidSolver.js";
export { WebglLightmapBaker, packLightmapAtlasUvs } from "./WebglLightmapBaker.js";
export { SvgfDenoiser } from "./SvgfDenoiserWebGL.js";
export {
  GaussianRayTracer,
  evalDivergenceFreeTriadKernel,
  advectGaussiansDivergenceFree,
  rayGaussianAnalyticalIntegral,
} from "./GaussianRayTracing.js";
export {
  ScreenSpaceContactShadows,
  SeparableSubsurfaceScattering,
  SSS_KERNEL_PRESETS,
} from "./ContactShadowSssWebGL.js";
// Techniques ported or adapted from Fable 5.2 works (attributions in THIRD_PARTY_NOTICES.md).
export { FlowFieldNav, collisionBoxBlocker, FLOW_UNREACHABLE, FLOW_BLOCKED, FLOW_WALKABLE, FLOW_SLOW } from "./FlowFieldNav.js";
export { WeaponFeel, ViewModelRig, AimAssist, AttackMagnet, spreadDirection } from "./FirstPersonRig.js";
export { solveTwoBoneIK, TwoBoneIK, FootPlanter, LegIKRig } from "./LimbIK.js";
export {
  GAIT_PRESETS,
  createGait,
  createGaitSample,
  sampleGait,
  sampleGaitPhase,
  nextFootfall,
  lastFootfall,
  nextLiftOff,
  forEachFootfall,
  naturalCycleTime,
  gaitCycleTime,
  fitGaitToSpeed,
  swingEase,
  swingLift,
} from "./ProceduralGait.js";
export { WfcTileset, WfcChunkGen, createDemoWfcTileset, DEMO_WFC_CHANNELS, ChunkRevealScheduler, FloatingOrigin } from "./WfcChunkGen.js";
export {
  SpineCurve,
  SpineTrail,
  SpineTexture,
  patchSpineDeformMaterial,
  setSpineDeformOffset,
  createSpineShadowMaterials,
  applySpineDeform,
  deformPointCpu,
} from "./SpineDeform.js";
export {
  CutsceneDirector,
  CutsceneFrame,
  ShotSample,
  CameraPose,
  CinematicGrade,
  CinematicLights,
  MonotoneTrack,
  BakedSpring,
  bakeSpring,
  springAnchor,
  toAnchor as toCinematicAnchor,
  pulseEnvelope,
  applyCinematicLights,
  dolly as cameraDolly,
  orbit as cameraOrbit,
  follow as cameraFollow,
  ride as cameraRide,
  closeUp as cameraCloseUp,
  crane as cameraCrane,
  weightedLook as cameraWeightedLook,
} from "./CutsceneDirector.js";
export { CinematicGradePass, CINEMATIC_GRADE_SHADER } from "./CinematicGradePass.js";
export { NormalDepthPass, NanGuardPass, TiltShiftPass, InkOutlinePass, KuwaharaPass, PixelArtPass, DEFAULT_PIXEL_PALETTE, PIXEL_ART_MAX_PALETTE } from "./StylizePasses.js";
