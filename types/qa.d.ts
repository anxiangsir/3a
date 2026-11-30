export function createDeterministicRng(seed?: number): () => number;
export function withSeededMathRandom<T>(seed: number, fn: () => T | Promise<T>): Promise<T>;
export function quantizeSnapshot<T>(value: T, decimals?: number): T;
export function digestSnapshots(snapshots: unknown): string;

export interface ReplayTapeEvent {
  frame: number;
  key?: string;
  down?: boolean;
  look?: [number, number];
  stick?: [number, number];
  action?: (ctx: { frame: number; dt: number; input: any }) => void;
}

export class ReplayHarness {
  dt: number;
  seed: number;
  constructor(opts: {
    dt?: number;
    seed?: number;
    input?: any;
    onKey?: ((key: string, isDown: boolean, frame: number) => void) | null;
    stepFrame: (dt: number, frameIndex: number) => void;
    sampleState?: ((frameIndex: number) => Record<string, any>) | null;
    sampleEvery?: number;
    debugBridge?: any;
  });
  run(tape?: ReplayTapeEvent[], totalFrames?: number): {
    frames: number;
    dt: number;
    snapshots: Array<Record<string, any>>;
    finalState: Record<string, any> | null;
    debugLog: Array<Record<string, any>>;
    digest: string;
  };
}

export function auditThreeHotPathAllocations(THREE: any, fn: () => void): {
  counts: Record<string, number> & { totalClones: number };
  elapsedMs: number;
};

export interface QaCheckResult {
  name: string;
  ok: boolean;
  issues: string[];
  [key: string]: any;
}

export function auditCrossFpsJumpParity(opts: {
  reset: () => void;
  triggerJump: () => void;
  releaseJump?: (() => void) | null;
  step: (dt: number, ctx?: { jumpHeld: boolean }) => void;
  getY: () => number;
  isOnGround: () => boolean;
  rates?: number[];
  settleSteps?: number;
  maxDurationSec?: number;
  maxSpreadM?: number;
  minJumpRiseM?: number;
  checkShortTap?: boolean;
  shortTapHoldSec?: number;
}): QaCheckResult;

export function auditHighSpeedFall(opts: {
  reset: (dropHeight: number) => void;
  step: (dt: number) => void;
  getY: () => number;
  getVy: () => number;
  isOnGround: () => boolean;
  getGroundY?: (() => number) | null;
  dropHeight?: number;
  dt?: number;
  maxSteps?: number;
  minExpectedFallSpeed?: number;
  maxTerminalSpeed?: number;
  maxTunnelErrorM?: number;
}): QaCheckResult;

export function auditSlopedSurfaceAabbs(
  gridOrWorld: any,
  opts?: { roadCategory?: string; maxFlatThickness?: number; maxAllowed?: number; sampleLimit?: number },
): QaCheckResult;

export function auditCeilingCollision(opts: {
  reset: () => void;
  step: (dt: number) => void;
  getY: () => number;
  getVy: () => number;
  ceilingY: number;
  headHeight?: number;
  dt?: number;
  steps?: number;
  toleranceM?: number;
}): QaCheckResult;

export function auditGlideEnergy(opts: {
  enterGlideAtHeight: (height: number) => void;
  setControls: (ctl: { forward: boolean; descend: boolean; ascend: boolean }) => void;
  step: (dt: number) => void;
  getY: () => number;
  getVy: () => number;
  getHorizSpeed: () => number;
  dt?: number;
  allowZeroGravityHover?: boolean;
  minDiveSpeedGain?: number;
  minFlareClimbM?: number;
  maxHoverDescendHorizSpeed?: number;
}): QaCheckResult;

export function auditOpenWorldSuite(adapter: {
  slopedAabbs?: { grid: any; opts?: Record<string, any> };
  jump?: Parameters<typeof auditCrossFpsJumpParity>[0];
  fall?: Parameters<typeof auditHighSpeedFall>[0];
  ceiling?: Parameters<typeof auditCeilingCollision>[0];
  glide?: Parameters<typeof auditGlideEnergy>[0];
  customChecks?: () => QaCheckResult[] | Promise<QaCheckResult[]>;
}): Promise<{
  ok: boolean;
  passed: number;
  failed: number;
  total: number;
  results: QaCheckResult[];
}>;

export function auditFluidConservationAndDynamics(opts?: {
  shallowWater?: any;
  freshBlood?: any;
  bloodPool?: any;
  step?: ((dt: number, stepIndex: number) => void) | null;
  sampleParticles?: ((stepIndex: number) => Array<Record<string, any>>) | null;
  dt?: number;
  steps?: number;
  freeEvolutionAfterStep?: number;
  maxVolumeDriftRatio?: number;
  maxDiffusionMassErrorRatio?: number;
  maxDryLeakage?: number;
  maxEnergyGainRatio?: number;
  minExpectedVorticity?: number;
  unforcedUpwardAccelTol?: number;
}): QaCheckResult;

export function auditTemporalConsistency(opts: {
  frames?: Array<Uint8Array | Uint8ClampedArray | Float32Array> | null;
  captureFrame?: ((frameIndex: number) => Uint8Array | Uint8ClampedArray | Float32Array) | null;
  step?: ((dt: number, frameIndex: number) => void) | null;
  width: number;
  height: number;
  isRgba?: boolean;
  valueScale?: number;
  dt?: number;
  numFrames?: number;
  maxAnalysisWidth?: number;
  maxFlowPx?: number;
  flickerDeltaThreshold?: number;
  activeDeltaThreshold?: number;
  maxWarpingError?: number;
  maxFlickerRatio?: number;
  maxTof?: number;
}): QaCheckResult;

export function auditCollisionPenetration(opts?: {
  flipbookPools?: any[];
  vfxSystem?: any;
  boneChains?: any[];
  samplePoints?: ((stepIndex: number) => Array<{ x: number; y: number; z: number; radius?: number }>) | null;
  step?: ((dt: number, stepIndex: number) => void) | null;
  sampleGround?: ((x: number, z: number) => number | { point: { y: number } }) | null;
  collisionWorld?: any;
  colliders?: Array<Record<string, any>>;
  dt?: number;
  steps?: number;
  skinToleranceM?: number;
  useParticleRadius?: boolean;
  maxPenetrationRate?: number;
  maxVolumePenetrationRatio?: number;
  maxAllowedDepthM?: number;
}): QaCheckResult;

export function buildOverdrawHeatmapRgba(
  counts: Uint8Array | Uint16Array,
  width: number,
  height: number,
): Uint8Array;

export function auditOverdraw(opts: {
  THREE?: any;
  renderer?: any;
  scene: any;
  camera: any;
  vfxSystem?: any;
  flipbookPools?: any[];
  maxWidth?: number;
  mode?: "pixel" | "quad";
  measureQuadWaste?: boolean;
  includeScreenPasses?: boolean;
  includeHeatmap?: boolean;
  redLayerThreshold?: number;
  whiteLayerThreshold?: number;
  maxMeanOverdraw?: number;
  maxRedZoneRatio?: number;
  maxWhiteZoneRatio?: number;
}): Promise<QaCheckResult>;

export function countActiveVfxPrimitives(opts?: {
  scene?: any;
  vfxSystem?: any;
  flipbookPools?: any[];
  bladeRibbons?: any[];
  particles2d?: any;
  extraCount?: (() => number) | null;
}): {
  activeParticles: number;
  activeTrailSegments: number;
  activeTotal: number;
  activeEmitters: number;
  totalCapacity: number;
};

export function auditActiveParticleCount(opts?: {
  scene?: any;
  vfxSystem?: any;
  flipbookPools?: any[];
  bladeRibbons?: any[];
  particles2d?: any;
  extraCount?: (() => number) | null;
  triggerBurst?: (() => void) | null;
  step?: ((dt: number, stepIndex: number) => void) | null;
  dt?: number;
  burstSteps?: number;
  settleSteps?: number;
  maxPeakParticles?: number;
  checkLifecycleDrain?: boolean;
  maxResidualAboveBaseline?: number;
}): QaCheckResult;

export function auditShaderComplexity(opts?: {
  THREE?: any;
  scene?: any;
  materials?: any[];
  vfxSystem?: any;
  postProcess?: any;
  onlyVfxMaterials?: boolean;
  maxFragmentTexSamples?: number;
  maxEstimatedAlu?: number;
  maxScreenGrabMaterials?: number;
  maxProceduralNoiseOps?: number;
}): Promise<QaCheckResult>;

export function auditTextureMemoryAndUvWaste(opts?: {
  THREE?: any;
  scene?: any;
  textures?: any[];
  renderTargets?: any[];
  vfxSystem?: any;
  flipbookPools?: any[];
  postProcess?: any;
  maxTotalVramMB?: number;
  maxUvWasteRatio?: number;
  minWasteCheckTexels?: number;
}): Promise<QaCheckResult>;

export function auditGpuFrameTimeDelta(opts: {
  renderer?: any;
  renderFrame: (frameIndex: number) => void;
  stepBaseline?: ((dt: number, frameIndex: number) => void) | null;
  triggerVfx?: (() => void) | null;
  stepActive?: ((dt: number, frameIndex: number) => void) | null;
  resetToBaseline?: (() => void) | null;
  dt?: number;
  warmupFrames?: number;
  baselineFrames?: number;
  activeFrames?: number;
  syncGlFinish?: boolean;
  maxDeltaMeanMs?: number;
  maxDeltaPeakMs?: number;
  maxDrawCallsDelta?: number;
}): Promise<QaCheckResult>;

export function auditVfxTimingAndSilhouette(opts: {
  frames?: Array<Uint8Array | Uint8ClampedArray | Float32Array> | null;
  captureFrame?: ((frameIndex: number) => Uint8Array | Uint8ClampedArray | Float32Array) | null;
  step?: ((dt: number, frameIndex: number) => void) | null;
  width: number;
  height: number;
  dt?: number;
  numFrames?: number;
  backgroundRgb?: [number, number, number] | null;
  activeDeltaThreshold?: number;
  minDecayToAttackRatio?: number;
  minPeakToMeanRatio?: number;
  maxEdgeClippingRatio?: number;
  maxDirtyBlackHaloRatio?: number;
  blackHaloDipThreshold?: number;
}): QaCheckResult;

export function auditVfxSuite(adapter: {
  conservation?: Parameters<typeof auditFluidConservationAndDynamics>[0];
  temporal?: Parameters<typeof auditTemporalConsistency>[0];
  penetration?: Parameters<typeof auditCollisionPenetration>[0];
  overdraw?: Parameters<typeof auditOverdraw>[0];
  particles?: Parameters<typeof auditActiveParticleCount>[0];
  shaders?: Parameters<typeof auditShaderComplexity>[0];
  textures?: Parameters<typeof auditTextureMemoryAndUvWaste>[0];
  frameTime?: Parameters<typeof auditGpuFrameTimeDelta>[0];
  timing?: Parameters<typeof auditVfxTimingAndSilhouette>[0];
  customChecks?: () => QaCheckResult[] | Promise<QaCheckResult[]>;
}): Promise<{
  ok: boolean;
  passed: number;
  failed: number;
  total: number;
  results: QaCheckResult[];
}>;

export function computeRelMse(
  testImg: ArrayLike<number>,
  refImg: ArrayLike<number>,
  opts?: { channels?: number; stride?: number; isSrgbBytes?: boolean; epsilon?: number },
): number;

export function computePixelsPerDegree(opts?: {
  monitorDistanceM?: number;
  monitorWidthM?: number;
  monitorResolutionX?: number;
}): number;

export function computeLdrFlip(
  testData: ArrayLike<number>,
  refData: ArrayLike<number>,
  width: number,
  height: number,
  opts?: { stride?: number; inputIsLinear?: boolean; pixelsPerDegree?: number },
): { mean: number; median: number; p95: number; max: number; width: number; height: number; errorMap: Float32Array };

export function computeHdrFlip(
  testHdr: ArrayLike<number>,
  refHdr: ArrayLike<number>,
  width: number,
  height: number,
  opts?: { stride?: number; exposures?: number[] | null; numExposures?: number; pixelsPerDegree?: number },
): { mean: number; median: number; p95: number; max: number; exposures: number[]; width: number; height: number; errorMap: Float32Array };

export function buildFlipMagmaHeatmapRgba(errorMap: ArrayLike<number>, width: number, height: number): Uint8Array;

export interface KinematicsTelemetrySnapshot {
  frames: number;
  boneCount: number;
  walkZeroFlips: number;
  maxBoneStepRad: number;
  maxBoneRadPerSec: number;
  maxYawStepRad: number;
  maxYawRadPerSec: number;
  overExtendedIkCount: number;
}

export class KinematicsTelemetry {
  walkHigh: number;
  walkLow: number;
  minDt: number;
  warmupFrames: number;
  frames: number;
  maxBoneStepRad: number;
  maxBoneRadPerSec: number;
  maxYawStepRad: number;
  maxYawRadPerSec: number;
  walkZeroFlips: number;
  overExtendedIkCount: number;
  constructor(opts?: {
    bones?: Iterable<{ quaternion: { x: number; y: number; z: number; w: number } }> | null;
    walkHigh?: number;
    walkLow?: number;
    minDt?: number;
    warmupFrames?: number;
  });
  setBones(bones: Iterable<{ quaternion: { x: number; y: number; z: number; w: number } }> | null): this;
  reset(): this;
  recordIkReach(rawDist: number, maxReach: number): boolean;
  sample(opts?: {
    dt?: number;
    yaw?: number | null;
    walk01?: number | null;
    bones?: Iterable<{ quaternion: { x: number; y: number; z: number; w: number } }> | null;
    ikOverExtended?: boolean;
  }): number;
  snapshot(): KinematicsTelemetrySnapshot;
}

export function normalizeSelfTestAssertions(raw: unknown, opts?: { maxChecks?: number }): QaCheckResult[];

export function auditKinematicsTelemetry(
  raw: KinematicsTelemetrySnapshot | Record<string, KinematicsTelemetrySnapshot> | null | undefined,
  opts?: {
    minFrames?: number;
    minIkFrames?: number;
    maxWalkZeroFlips?: number;
    maxBoneRadPerSec?: number;
    maxBoneStepRad?: number;
    maxYawRadPerSec?: number;
    maxYawStepRad?: number;
    maxOverExtendedIkRatio?: number;
    maxRigs?: number;
  },
): QaCheckResult[];

export function audit3dKinematicsSource(
  sources: Map<string, string> | Array<[string, string]> | Record<string, string>,
  opts?: { hasFixedLogicTick?: boolean },
): QaCheckResult;

export function evaluateMobileViewportAudit(
  metrics: { width?: number; height?: number; scrollWidth?: number; overflowElements?: string[] } | null | undefined,
  opts?: { expectedWidth?: number; expectedHeight?: number; maxScrollOverflowPx?: number },
): QaCheckResult;
