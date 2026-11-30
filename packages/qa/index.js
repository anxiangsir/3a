// 3a/qa — Reusable QA, deterministic replay, allocation auditing, and physics health checks.
export {
  createDeterministicRng,
  withSeededMathRandom,
  quantizeSnapshot,
  digestSnapshots,
  ReplayHarness,
  auditThreeHotPathAllocations,
} from "./ReplayHarness.js";
export {
  auditCrossFpsJumpParity,
  auditHighSpeedFall,
  auditSlopedSurfaceAabbs,
  auditCeilingCollision,
  auditGlideEnergy,
  auditOpenWorldSuite,
} from "./PhysicsHealthChecks.js";
export {
  auditFluidConservationAndDynamics,
  auditTemporalConsistency,
  auditCollisionPenetration,
  buildOverdrawHeatmapRgba,
  auditOverdraw,
  countActiveVfxPrimitives,
  auditActiveParticleCount,
  auditShaderComplexity,
  auditTextureMemoryAndUvWaste,
  auditGpuFrameTimeDelta,
  auditVfxTimingAndSilhouette,
  auditVfxSuite,
} from "./VfxMetrics.js";
export {
  computeRelMse,
  computePixelsPerDegree,
  computeLdrFlip,
  computeHdrFlip,
  buildFlipMagmaHeatmapRgba,
} from "./FlipMetric.js";
export {
  KinematicsTelemetry,
  normalizeSelfTestAssertions,
  auditKinematicsTelemetry,
  audit3dKinematicsSource,
  evaluateMobileViewportAudit,
} from "./PlaytestAudits.js";
