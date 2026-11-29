import type * as THREE from "three";
import type { FloatVertexAttributeTexture, MeshBVH, MeshBVHUniformStruct } from "three-mesh-bvh";
import type { Pass } from "three/addons/postprocessing/Pass.js";
import type { ResolutionGovernor, ResolutionGovernorOptions, ShaderCompileMonitor, TimeScaleStack } from "./core.js";

export const TAU: number;
export const DEG: number;
export function wrapAngle(a: number): number;
export function curveAt(keys: number[][], t: number, fallback?: number): number;
export function pointInBoxMarker(marker: { center: number[]; halfExtents: number[]; yaw?: number }, pos: { x: number; y: number; z: number }): boolean;
export function arenaYawToActorYaw(yaw: number): number;
export function hFovToVFovDeg(hFovDeg: number, aspect: number): number;

export interface StageWarmUpStats {
  compiledPasses: number;
  variantPasses: number;
  extraObjectsCompiled: number;
  texturesInitialized: number;
  usedAsync: boolean;
  durationMs: number;
  skipped: boolean;
  /** Present when `textureBytesPerFrame > 0`. */
  textureBytes?: number;
  textureUploadFrames?: number;
  /** Present when `settleFrames > 0`. */
  settleFramesRendered?: number;
  settleCompiles?: number;
  settled?: boolean;
  settleSkipped?: boolean;
}

/** `Stage` governor options: a `ResolutionGovernor` config plus how the stage feeds it. */
export interface StageGovernorOptions extends ResolutionGovernorOptions {
  /** Feed `render()`-to-`render()` wall time automatically (default true); false → call `governFrame(dt)` yourself. */
  autoFeed?: boolean;
  /** Feed EXT_disjoint_timer_query_webgl2 GPU time when available. */
  gpuTiming?: boolean;
  /** Pixel ratio at scale 1 (default: the stage's own DPR cap, else the renderer's current ratio). */
  basePixelRatio?: number;
}

export class Stage {
  mobile: boolean;
  shadowSize: number;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  sun: THREE.DirectionalLight | null;
  hemi: THREE.HemisphereLight | null;
  skyDome: THREE.Mesh | null;
  /** Baked equirectangular sky gradient used as `scene.background` and (PMREM-filtered) `scene.environment`. */
  skyTexture: THREE.DataTexture | null;
  /** Post-process stack `render()` routes through when set (see `setPostProcess`). */
  post: StagePostProcess | null;
  pointLights: THREE.PointLight[];
  sunDir: THREE.Vector3;
  readonly dom: HTMLCanvasElement | null;
  /** Opt-in dynamic resolution governor (`null` unless configured). */
  governor: ResolutionGovernor | null;
  constructor(
    container: HTMLElement | null,
    opts?: { mobile?: boolean; fov?: number; antialias?: boolean; renderer?: THREE.WebGLRenderer | null; governor?: ResolutionGovernor | StageGovernorOptions | null },
  );
  registerWarmUpVariant(variant: { root: THREE.Object3D; mutate: (material: THREE.Material) => boolean | void }): () => void;
  warmUp(opts?: {
    targets?: THREE.Object3D[] | null;
    variants?: any[];
    extraObjects?: THREE.Object3D[];
    initTextures?: boolean;
    async?: boolean;
    /** Render real frames until this many in a row compile nothing (0 = off). */
    settleFrames?: number;
    maxSettleFrames?: number;
    /** Yield a frame whenever this many estimated texture bytes were uploaded (0 = off). */
    textureBytesPerFrame?: number;
    nextFrame?: (() => Promise<void>) | null;
    compileMonitor?: ShaderCompileMonitor | null;
  }): Promise<StageWarmUpStats>;
  /** Feeds one displayed frame to the governor; returns whether the render scale changed. */
  governFrame(dtSeconds: number, gpuMs?: number): boolean;
  /**
   * Lights the stage from arena metadata. `sky` accepts `zenith` (or `top`), `horizon`, `ground`, `glow`, `clouds`
   * and `intensity` (see `bakeGradientSkyTexture`), or a single `color`; the gradient becomes the background and
   * the image-based lighting. Also reads `fog`, `sun`, `hemiIntensity`, `environmentIntensity`, `exposure`,
   * `cameraFar` and `pointLights`.
   */
  setupEnvironment(arena?: Record<string, any>, opts?: { skyDomeTexture?: THREE.Texture | null }): void;
  addPointLights(lights?: Array<Record<string, any>>): THREE.PointLight[];
  mountSkyDome(skyTexture: THREE.Texture, opts?: Record<string, any>): THREE.Mesh | null;
  applyArenaRvtBlending(arenaScene: THREE.Object3D, rvtConfig: any, opts?: Record<string, any>): number;
  mountArenaMesh(arenaScene: THREE.Object3D, arenaJson: any, opts?: { shadowPadding?: number; occluderRadius?: number }): THREE.Object3D[];
  followSun(focus: THREE.Vector3, snapStep?: number): void;
  configureShadowThrottle(opts?: { enabled?: boolean; minMoveDist?: number; maxIntervalFrames?: number }): this;
  markShadowDirty(): void;
  setShadowsEnabled(enabled: boolean): void;
  /** Routes `render()` through `post` (e.g. a `PostProcessStack`); `null` renders directly again. */
  setPostProcess(post: StagePostProcess | null): this;
  render(): void;
  dispose(): void;
}

export interface StagePostProcess {
  render(): void;
  setSize?(width: number, height: number): void;
  setCamera?(camera: THREE.Camera): void;
  dispose?(): void;
}

export class OrbitCamera {
  camera: THREE.PerspectiveCamera;
  yaw: number;
  pitch: number;
  distance: number;
  lockDistance: number;
  curDistance: number;
  obstructedDistance: number;
  sens: number;
  height: number;
  smoothTarget: THREE.Vector3;
  first: boolean;
  constructor(camera: THREE.PerspectiveCamera, world: any, occluders?: THREE.Object3D[], opts?: { distance?: number; lockDistance?: number; sens?: number; height?: number });
  setWorld(world: any, occluders?: THREE.Object3D[]): void;
  basis(out?: { f: THREE.Vector3; r: THREE.Vector3 } | null): { f: THREE.Vector3; r: THREE.Vector3 };
  snap(yaw: number, pitch?: number): void;
  update(dt: number, focus: THREE.Vector3, mouse: { dx: number; dy: number }, lockTarget?: THREE.Vector3 | null): void;
}
export { OrbitCamera as OrbitCam };

export function parseCollisionBinary(bytes: Uint8Array, meshoptDecoder?: any): THREE.BufferGeometry;

export interface RaycastHit {
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
}

export class CollisionWorld {
  geometry: THREE.BufferGeometry;
  mesh: THREE.Mesh;
  playCenter: THREE.Vector3;
  playRadius: number;
  playBounds: { minX: number; maxX: number; minZ: number; maxZ: number } | null;
  constructor(geometry: THREE.BufferGeometry, arenaJson?: any);
  isInsideArena(pos: { x: number; z: number }, margin?: number): boolean;
  clampToArena(pos: { x: number; z: number }, radius?: number): boolean;
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, far?: number, out?: RaycastHit | null): RaycastHit | null;
  groundAt(x: number, z: number, fromY: number, maxDrop: number, out?: RaycastHit | null): RaycastHit | null;
}

export class CapsuleController {
  radius: number;
  height: number;
  stepHeight: number;
  snap: number;
  gravity: number;
  vy: number;
  grounded: boolean;
  noGravity: boolean;
  limitArea: boolean;
  areaLatch: boolean;
  constructor(world: CollisionWorld | HeightfieldGrid, capsule: { radius: number; halfHeight: number }, opts?: Record<string, any>);
  move(pos: THREE.Vector3, delta: THREE.Vector3, dt: number): THREE.Vector3;
}

export class HeightfieldGrid {
  minX: number;
  minZ: number;
  step: number;
  rows: number;
  cols: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  playBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  playCenter: THREE.Vector3;
  playRadius: number;
  constructor(spec: {
    minX: number;
    minZ: number;
    step: number;
    values: (number | null)[][] | Float32Array;
    cols?: number;
    rows?: number;
    bounds?: { minX: number; maxX: number; minZ: number; maxZ: number };
  });
  sampleHeight(x: number, z: number): number;
  normalAt(x: number, z: number, out?: THREE.Vector3): THREE.Vector3;
  isInsideArena(pos: { x: number; z: number }, margin?: number): boolean;
  clampToArena(pos: { x: number; z: number }, radius?: number): boolean;
  groundAt(x: number, z: number, fromY?: number, maxDrop?: number, out?: RaycastHit | null): RaycastHit | null;
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, far?: number, out?: RaycastHit | null): RaycastHit | null;
}

export interface PackedClipDescriptor {
  name: string;
  duration: number;
  loop?: boolean;
}

export class CrossfadeClock<TClip extends PackedClipDescriptor = PackedClipDescriptor> {
  clip: TClip | null;
  time: number;
  speed: number;
  prevClip: TClip | null;
  prevTime: number;
  blend: number;
  play(clip: TClip, fade?: number, speed?: number): void;
  ensure(clip: TClip, fade?: number): void;
  update(dt: number, overrideTime?: number): number;
}

export class DualClipBlender {
  root: THREE.Object3D | null;
  mixer: THREE.AnimationMixer | null;
  clipMap: Map<string, THREE.AnimationClip>;
  readonly ready: boolean;
  constructor(root?: THREE.Object3D | null, clips?: THREE.AnimationClip[]);
  bind(root: THREE.Object3D | null, clips?: THREE.AnimationClip[]): this;
  apply(
    currName: string,
    currTime: number,
    currLoop: boolean,
    prevName?: string | null,
    prevTime?: number,
    prevLoop?: boolean,
    blend?: number,
  ): boolean;
}

export interface PackedTrackMeta {
  offset: number;
  duration: number;
  samples: number;
}

export interface PackedSampleFrame {
  a: number;
  b: number;
  u: number;
  at(k: number): number;
}

export class PackedMotionBank {
  data: Float32Array;
  stride: number;
  constructor(bytesOrFloats: Uint8Array | Float32Array, stride: number);
  sample(track: PackedTrackMeta, time: number): PackedSampleFrame;
  sampleRotation(frame: PackedSampleFrame, offset: number, out?: THREE.Quaternion, scratch?: THREE.Quaternion): THREE.Quaternion;
  applySocket(frame: PackedSampleFrame, offset: number, node: THREE.Object3D, prevFrame?: PackedSampleFrame | null, blend?: number): THREE.Object3D;
  sampleEdgePoint(track: PackedTrackMeta, time: number, socketOffset: number, tipLocalXYZ: readonly number[] | null, isTip?: boolean, out?: THREE.Vector3): THREE.Vector3;
  advance(
    actor: { pos: { x: number; z: number }; lift: number; yaw: number },
    track: PackedTrackMeta,
    loop: boolean,
    from: number,
    to: number,
    horizontalScale?: number,
    headingOffset?: number,
  ): void;
}

export interface SweptBlade {
  group: THREE.Object3D;
  base: THREE.Vector3;
  tip: THREE.Vector3;
  radius: number;
  tipRadius?: number;
}

export interface BladeHitWindow<THand extends string = string> {
  from: number;
  to: number;
  hands: THand[];
  every?: number;
  [key: string]: any;
}

export interface BladeSweepHit<THand extends string = string, TWin extends BladeHitWindow<THand> = BladeHitWindow<THand>> {
  window: TWin;
  index: number;
  hand: THand;
  at: THREE.Vector3;
}

export function segmentDistance(
  p1: THREE.Vector3,
  q1: THREE.Vector3,
  p2: THREE.Vector3,
  q2: THREE.Vector3,
  outOnFirst?: THREE.Vector3 | null,
  outOnSecond?: THREE.Vector3 | null,
): number;

export function segSegDist2(p1: THREE.Vector3, q1: THREE.Vector3, p2: THREE.Vector3, q2: THREE.Vector3): number;
export function hurtCapsule(animator: any, cap: { radius: number; halfHeight: number }, out: { a: THREE.Vector3; b: THREE.Vector3; r: number }): { a: THREE.Vector3; b: THREE.Vector3; r: number };
export function blockMove(pos: { x: number; z: number }, delta: { x: number; z: number }, other: { x: number; z: number }, R: number): { x: number; z: number };

export class HitTracker {
  constructor(animator: any, defaultRadius?: number);
  reset(): void;
  test(cap: { a: THREE.Vector3; b: THREE.Vector3; r: number }, targetId: string): Array<{ event: any; point: THREE.Vector3 }>;
  overlapsNow(type: string, cap: { a: THREE.Vector3; b: THREE.Vector3; r: number }): any;
}

export class BladeSweepTracker {
  edge(blade: SweptBlade, outBase?: THREE.Vector3, outTip?: THREE.Vector3): [THREE.Vector3, THREE.Vector3];
  remember(blades: Array<SweptBlade | null | undefined>): void;
  forget(): void;
  sweep<THand extends string, TWin extends BladeHitWindow<THand>>(opts: {
    prevT: number;
    curT: number;
    windows: TWin[] | undefined;
    resolveBlade: (hand: THand) => SweptBlade | null | undefined;
    struck: Map<number, number>;
    capA: THREE.Vector3;
    capB: THREE.Vector3;
    targetRadius: number;
  }): readonly BladeSweepHit<THand, TWin>[];
}

export class PoiseMeter {
  maxPoise: number;
  regenDelay: number;
  regenRate: number;
  airLiftThreshold: number;
  poise: number;
  wait: number;
  constructor(opts?: { maxPoise?: number; regenDelay?: number; regenRate?: number; airLiftThreshold?: number });
  reset(): void;
  update(dt: number, opts?: { paused?: boolean }): number;
  applyDamage(amount: number, opts?: { lift?: number; immune?: boolean }): boolean;
  canRiposte(
    attackerPos: { x: number; z: number },
    targetPos: { x: number; z: number },
    targetYaw: number,
    opts?: { active?: boolean; time?: number; minTime?: number; maxTime?: number; maxDist?: number; minDist?: number; minDot?: number },
  ): boolean;
  alignRipostePair(
    attacker: { pos: { set(x: number, y: number, z: number): any }; yaw: number; lift: number },
    target: { pos: { x: number; y: number; z: number }; yaw: number; lift: number },
    standoff?: number,
  ): void;
}

export function resolveShieldGuard(opts: {
  guarding?: boolean;
  defenderPos: { x: number; z: number };
  defenderYaw: number;
  defenderHp: number;
  defenderStamina: number;
  attackerPos: { x: number; z: number };
  damage: number;
  elemShare?: number;
  staminaImpact?: number;
  shield: { phys?: number; elem?: number; holy?: number; stability?: number; minFrontDot?: number } | null;
}): {
  guarded: boolean;
  outcome: "block" | "break" | "hit";
  hpDamage: number;
  staminaSpent: number;
};

export interface FlipbookSpawnOptions {
  pos: readonly [number, number, number] | number[];
  vel?: readonly [number, number, number] | number[];
  life: number;
  size0: number;
  size1?: number;
  stretch?: number;
  gravity?: number;
  drag?: number;
  bounce?: boolean;
  rot?: number;
  spin?: number;
  mode?: 0 | 1 | 2;
  color0: [number, number, number];
  color1?: [number, number, number];
  hdr?: number;
  alpha?: number;
  fadeIn?: number;
  fadeOut?: number;
  frameStart?: number;
  frameEnd?: number;
}

export class FlipbookPool {
  readonly mesh: THREE.InstancedMesh;
  readonly cols: number;
  readonly rows: number;
  readonly maxCount: number;
  constructor(
    scene: THREE.Scene | null,
    texture: THREE.Texture,
    opts?: {
      cols?: number;
      rows?: number;
      maxCount?: number;
      additive?: boolean;
      lumaAlpha?: boolean;
      renderOrder?: number;
      groundHeight?: ((x: number, z: number) => number) | null;
      rng?: () => number;
    },
  );
  spawn(opts: FlipbookSpawnOptions): any;
  clear(): void;
  update(dt: number): boolean;
}

export class BladeRibbon {
  readonly mesh: THREE.Mesh;
  readonly mat: THREE.ShaderMaterial;
  constructor(
    scene: THREE.Scene | null,
    gradTex: THREE.Texture,
    wispTex?: THREE.Texture | null,
    opts?: {
      maxSamples?: number;
      lifetime?: number;
      coreColor?: THREE.Color | [number, number, number];
      edgeColor?: THREE.Color | [number, number, number];
      wispWeight?: number;
      renderOrder?: number;
      subdiv?: number;
    },
  );
  clear(): void;
  update(
    dt: number,
    time: number,
    emit: boolean,
    base?: readonly [number, number, number] | THREE.Vector3 | null,
    tip?: readonly [number, number, number] | THREE.Vector3 | null,
    opacity?: number,
    lifetimeOverride?: number | null,
  ): void;
}

export interface GradientSkyDesc {
  zenith?: number | string | [number, number, number];
  horizon?: number | string | [number, number, number];
  ground?: number | string | [number, number, number];
  intensity?: number;
  glow?: { color?: number | string | [number, number, number]; intensity?: number; height?: number } | null;
  clouds?: { coverage?: number; color?: number | string | [number, number, number]; scale?: number; seed?: number } | null;
}

export function bakeGradientSkyTexture(desc?: GradientSkyDesc, opts?: { width?: number; height?: number }): THREE.DataTexture;
export function createLut3DTexture(bytes: Uint8Array | ArrayBuffer, size?: number): THREE.Data3DTexture;

export class PostProcessStack {
  readonly composer: any;
  readonly renderPass: any;
  readonly gtaoPass: any;
  readonly bloomPass: any;
  readonly vignettePass: any;
  readonly outputPass: any;
  readonly lutPass: any;
  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    opts?: {
      width?: number;
      height?: number;
      samples?: number;
      gtao?: { radius?: number; distanceExponent?: number; thickness?: number; distanceFallOff?: number; blendIntensity?: number } | null;
      bloom?: { strength?: number; radius?: number; threshold?: number } | null;
      vignette?: number;
      lut?: { texture?: THREE.Data3DTexture; bytes?: Uint8Array; size?: number; intensity?: number } | Uint8Array | null;
      /** Replaces the `RenderPass` (e.g. `TemporalUpscalePass` from `3a/t1`); disposed with the stack. */
      scenePass?: (Pass & { camera?: THREE.Camera }) | null;
    },
  );
  setCamera(camera: THREE.Camera): void;
  /** Passes added with `insertPass`, in chain order. */
  readonly insertedPasses: Pass[];
  /** Inserts a pass relative to a built-in slot (default `{ before: "output" }`); disabled slots resolve to the next one. */
  insertPass<T extends Pass>(pass: T, where?: { before?: PostProcessStackSlot; after?: PostProcessStackSlot }): T;
  removePass(pass: Pass): boolean;
  setSize(width: number, height: number): void;
  render(): void;
  dispose(): void;
}

export type PostProcessStackSlot = "scene" | "gtao" | "bloom" | "vignette" | "output" | "lut";

export function placeSpatialVoice(
  pos: readonly [number, number, number],
  forward: readonly [number, number, number],
  right: readonly [number, number, number],
  at: readonly [number, number, number],
  falloff?: number,
): [number, number, number];
export function panGains(pan: number): [number, number];
export function buildSoftKneeCurve(samples?: number, knee?: number): Float32Array;

export class SubtitleTimeline<TKey extends string = string> {
  constructor(tracks?: Record<TKey, Array<{ from: number; to: number; text: string }>>);
  play(id: TKey): void;
  update(dt: number): void;
  current(): string | null;
  reset(): void;
}

export interface AudioRecordingProbe {
  posts: Array<Record<string, any>>;
  started: Array<{ sound: string; time: number; gain: number; pitch: number; loop: boolean }>;
  decoded: Array<{ sound: string; ok: boolean; duration?: number }>;
  state(): string;
  record(): void;
  finish(): Promise<{ data: string; duration: number; peak: number; rms: number; clipped: number }>;
}

export class SpatialSoundBank {
  muted: boolean;
  clock: number;
  dispatched: Array<Record<string, any>>;
  probe: AudioRecordingProbe | null;
  constructor(
    manifest?: Record<string, Array<{ file: string; [key: string]: any }>>,
    opts?: {
      baseUrl?: string;
      aliases?: Record<string, string>;
      levels?: Record<string, number>;
      intervals?: Record<string, number>;
      masterGain?: number;
      outputGain?: number;
      rng?: () => number;
    },
  );
  resolveRole(name: string): string;
  allFiles(): string[];
  soundFile(name: string): string | null;
  installProbe(targetGlobal?: any, prop?: string): AudioRecordingProbe;
  unlock(): AudioContext | null;
  preload(files?: string[]): Promise<any[]>;
  playRole(
    name: string,
    opts?: {
      at?: { x: number; y: number; z: number } | readonly [number, number, number] | null;
      gain?: number;
      pitch?: number;
      yOffset?: number;
      falloff?: number | null;
      loop?: boolean;
      key?: string;
    },
  ): boolean;
  playFile(
    sound: string | null,
    opts?: {
      at?: readonly [number, number, number];
      gain?: number;
      pitch?: number;
      falloff?: number;
      loop?: boolean;
      key?: string;
    },
  ): boolean;
  stop(key?: string, fadeSec?: number): void;
  setListener(pos: [number, number, number], forward: [number, number, number], right: [number, number, number]): void;
  setListenerFromCamera(camera: THREE.Camera): void;
  step(dt: number): void;
  setMuted(muted: boolean): boolean;
  toggleMute(): boolean;
  reset(): void;
  dispose(): void;
}

export class Animator { [key: string]: any; constructor(...args: any[]); }
export { Animator as Character };
export function targetMoveScale(...args: any[]): number;
export function normalizeClipMeta(meta: any): any;
export class LocoMatcher { [key: string]: any; constructor(...args: any[]); }
export class PlayerLocomotion { [key: string]: any; constructor(...args: any[]); }
export function computeDamage(...args: any[]): any;
export function sampleDonutPoints(...args: any[]): any;
export function pickStrafePoint(...args: any[]): any;
export function pickCameraFrontPoint(...args: any[]): any;
export class BehaviorTree { [key: string]: any; constructor(...args: any[]); }
export function findBtService(...args: any[]): any;
export class CbgRunner { [key: string]: any; constructor(...args: any[]); }
export class MaterialFx { [key: string]: any; constructor(...args: any[]); }
export function patchFxMaterial(...args: any[]): any;
export function makeFxUniforms(...args: any[]): any;
export class Ghosts { [key: string]: any; constructor(...args: any[]); }
export class ScreenPass { [key: string]: any; constructor(...args: any[]); }
export class Arcs { [key: string]: any; constructor(...args: any[]); }
export class FlashLights {
  [key: string]: any;
  constructor(...args: any[]);
  /** `ManyLightBuffer` fed by `attachManyLights`, or `null` (top-N PointLights). */
  manyLights: ManyLightBuffer | null;
  /** Flashes that found no free `ManyLightBuffer` slot in the last update (lit by the PointLight pool instead). */
  overflow: number;
  /** Routes every active flash into `buffer` (ReSTIR direct lighting); `null` returns to the top-N PointLights. */
  attachManyLights(buffer: ManyLightBuffer | null): void;
}
export function lutAt(...args: any[]): number;
export function installUnitlessFalloff(): void;
export class VfxSystem { [key: string]: any; constructor(...args: any[]); }
export class SpriteLayer { [key: string]: any; constructor(...args: any[]); }
export class Ribbon { [key: string]: any; constructor(...args: any[]); }
export class ScreenGrab { [key: string]: any; constructor(...args: any[]); }
export class AudioSystem { [key: string]: any; constructor(...args: any[]); }
export class ProjectileSystem { [key: string]: any; constructor(...args: any[]); }
export class Actor { [key: string]: any; constructor(...args: any[]); }
export class PlayerBrain { [key: string]: any; constructor(...args: any[]); }
export class AIBrain { [key: string]: any; constructor(...args: any[]); }
export class CombatWorld { [key: string]: any; constructor(...args: any[]); }
export class Action3DEngine { [key: string]: any; constructor(...args: any[]); }
export class ChunkStreamer { [key: string]: any; constructor(...args: any[]); }
export class ObbSpatialGrid { [key: string]: any; constructor(...args: any[]); }
export const GEOPACK_MAGIC: number;
export function encodeGeometryPack(...args: any[]): Uint8Array;
export function parseGeometryPack(...args: any[]): any;
export class AsyncTexturePool { [key: string]: any; constructor(...args: any[]); }
export class StaticBatchGroup { [key: string]: any; constructor(...args: any[]); }
export class CrowdLodScheduler { [key: string]: any; constructor(...args: any[]); }

// v0.5.0 — ARPG plugins, open-world traversal, vehicle/aircraft mount, skeleton rig, scatter & sky
export function sumBuffTableAttr(buffs: Record<string, any>, ids: Array<string | number>, attr: string, type?: string): number;
export function isSkillAllowedInWindow(cw: { whitelist?: Array<string | number>; blacklist?: Array<string | number> } | null | undefined, skillId: string | number): boolean;
export function saveVitals(actor: any): Record<string, any>;
export function loadVitals(actor: any, snap: Record<string, any>): void;
export function swapActorForm(actor: any, form: { id: string; ch: any; ctl?: any }, opts?: { loco?: boolean }): void;
export class BuffStack { [key: string]: any; constructor(opts?: { events?: any; owner?: any }); }
export class SkillSlotManager { [key: string]: any; constructor(opts?: { events?: any; getResource?: any; spendResource?: any }); }
export class StanceFocusController { [key: string]: any; constructor(opts?: Record<string, any>); }
export class FormSwapController { [key: string]: any; constructor(actor: any, opts?: { baseFormId?: string; events?: any }); }
export class SummonManager { [key: string]: any; constructor(opts?: { maxActive?: number; events?: any }); }

export function findSolidLandingNear(ax: number, ay: number, az: number, approachX: number, approachZ: number, sampleGround?: any, isBlocked?: any): { x: number; y: number; z: number; hasRoof: boolean };
export class GrappleGliderController { [key: string]: any; constructor(opts?: Record<string, any>); }
export function setBoneAxisDelta(bones: Record<string, any>, restQuats: Record<string, any>, name: string, axis: THREE.Vector3, angle: number): boolean;
export class ArcadeVehicleController { [key: string]: any; constructor(opts?: Record<string, any>); }
export class MountController { [key: string]: any; constructor(opts?: { maxInteractDist?: number; events?: any }); }

export function applySkeletonClip(bones: Record<string, any>, restQuats: Record<string, any> | null, restPos: Record<string, any> | null, clip: any, timeSec: number, blendAlpha?: number, loop?: boolean): void;
export class AclClipPlayer { [key: string]: any; constructor(bones: Record<string, any>, opts?: Record<string, any>); }
/** Opt-in Divide-and-Truncate collision for `BoneChainPhysics` chain joints against body capsules (D1). */
export interface BoneChainCollisionOptions {
  capsules: Array<{ bone: THREE.Object3D; a: number[]; b?: number[]; radius: number }>;
  frame?: THREE.Object3D;
  radius?: number;
  mode?: "planar" | "isotropic";
  relaxation?: number;
  samples?: number;
  bisect?: number;
  enabled?: boolean;
}
export class BoneChainPhysics {
  [key: string]: any;
  constructor(opts?: Record<string, any> & { collision?: BoneChainCollisionOptions | null });
  setCollision(opts: BoneChainCollisionOptions | null): this;
  /** DAT joint radius while collision is enabled, else `undefined` (read by `auditCollisionPenetration({ boneChains })`). */
  readonly collisionRadius: number | undefined;
  jointSamples(out?: Array<{ x: number; y: number; z: number; radius: number }>): Array<{ x: number; y: number; z: number; radius: number }>;
}
export class CharacterSwitcher { [key: string]: any; constructor(opts?: { events?: any }); }

export function createSeededRng(seed?: number): () => number;
export function createGrassClusterGeometry(opts?: Record<string, any>): THREE.BufferGeometry;
export class InstancedScatter { [key: string]: any; constructor(opts?: Record<string, any>); }

export const SKY_PRESETS: Record<string, Record<string, any>>;
export function createSkyDome(presetOrName?: string | Record<string, any>, opts?: { radius?: number }): THREE.Mesh;
export function buildProceduralEnvMap(renderer: THREE.WebGLRenderer, presetOrName?: string | Record<string, any>): THREE.WebGLRenderTarget;
export class TimeOfDayController { [key: string]: any; constructor(opts: Record<string, any>); }
export class SkylineBackdrop { [key: string]: any; constructor(opts?: Record<string, any>); }
export class SmashablePropPool { [key: string]: any; constructor(scene: THREE.Scene, opts?: Record<string, any>); }
export class TrafficSplineSystem { [key: string]: any; constructor(scene: THREE.Scene, opts?: Record<string, any>); }

// Interactive shallow-water blood pool & persistent blood decals
export function makeProceduralWaveTexture(size?: number): THREE.DataTexture;
export function patchBloodWaterShader(
  shader: { uniforms: Record<string, any>; vertexShader: string; fragmentShader: string },
  opts?: boolean | {
    reflection?: boolean;
    skyOcclusion?: [number, number];
    floaterTint?: [number, number, number];
    floaterAlbedo?: number;
    floaterOpacity?: number;
    freshBlood?: [number, number, number];
    waterF0?: number;
    extinction?: [number, number, number];
    heightSpan?: number;
    bodyColorA?: [number, number, number];
    bodyColorB?: [number, number, number];
    scatterFloor?: [number, number, number];
  },
): void;

export class ShallowWater {
  cols: number;
  rows: number;
  dx: number;
  dz: number;
  depths: Float32Array;
  height: Float32Array;
  velocity: Float32Array;
  nextVelocity: Float32Array;
  foam: Float32Array;
  pixels: Uint8Array;
  stepSize: number;
  accumulator: number;
  constructor(
    cols: number,
    rows: number,
    width: number,
    length: number,
    depths: Float32Array,
    opts?: {
      gravity?: number;
      dryThreshold?: number;
      dampingRate?: number;
      foamDecayRate?: number;
      foamVelocityThreshold?: number;
      maxHeight?: number;
    },
  );
  impulse(x: number, z: number, strength?: number, radius?: number): void;
  step(dt: number): void;
  update(dt: number): boolean;
  encode(): void;
  reset(): void;
}

export class FreshBlood {
  cols: number;
  rows: number;
  dx: number;
  dz: number;
  depths: Float32Array;
  value: Float32Array;
  next: Float32Array;
  pixels: Uint8Array;
  active: boolean;
  constructor(
    cols: number,
    rows: number,
    dx: number,
    dz: number,
    depths: Float32Array,
    opts?: { diffusion?: number; fade?: number; rate?: number; dryThreshold?: number },
  );
  add(x: number, z: number, amount: number, radius: number): void;
  step(dt: number): void;
  update(dt: number): boolean;
  reset(): void;
}

export class PoolReflection {
  mirror: any;
  matrix: THREE.Matrix4;
  ready: { value: number };
  constructor(
    scene: THREE.Scene,
    height: number,
    opts?: {
      scenery?: THREE.Object3D | null;
      center?: THREE.Vector3;
      radius?: number;
      textureWidth?: number;
      textureHeight?: number;
      refreshHz?: number;
      lowFpsRefreshHz?: number;
      getFps?: (() => number) | null;
    },
  );
  includeScenery(root: THREE.Object3D, center?: THREE.Vector3, radius?: number): void;
  includeObject(obj: THREE.Object3D): void;
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void;
  reset(): void;
  dispose(): void;
}

export class BloodPool {
  readonly mesh: THREE.Mesh;
  readonly simulation: ShallowWater;
  readonly fresh: FreshBlood;
  readonly reflection: PoolReflection | null;
  readonly stateTexture: THREE.DataTexture;
  readonly freshTexture: THREE.DataTexture;
  readonly mask: THREE.DataTexture;
  readonly depths: Float32Array;
  readonly height: number;
  constructor(opts: {
    scene: THREE.Scene;
    renderer?: THREE.WebGLRenderer | null;
    boundsMin: readonly [number, number];
    boundsMax: readonly [number, number];
    height?: number;
    sampleGround?: (x: number, z: number, fromY: number, maxDrop: number) => { point: { y: number }; normal?: { y: number } } | null;
    cols?: number | null;
    rows?: number | null;
    mobile?: boolean;
    waveTexture?: THREE.Texture | null;
    waterFrame?: { snapshot?: { texture?: THREE.Texture; depthTexture?: THREE.Texture }; size?: THREE.Vector2; ready?: { value: number }; capture?: (r: THREE.WebGLRenderer, c: THREE.Camera) => void } | null;
    reflection?: boolean;
    reflectionScenery?: THREE.Object3D | null;
    reflectionCenter?: THREE.Vector3 | null;
    reflectionRadius?: number;
    getFps?: (() => number) | null;
    shaderOptions?: Record<string, any>;
    simulationOptions?: Record<string, any>;
    freshOptions?: Record<string, any>;
    maxDepth?: number;
    minDepth?: number;
  });
  contains(point: { x: number; z: number }): boolean;
  surfaceAt(point: { x: number; y: number; z: number }): number | null;
  disturb(point: { x: number; z: number }, strength?: number): boolean;
  addBlood(amount: number, point: { x: number; z: number }, radius?: number): boolean;
  trackActors(actors: Array<Record<string, any>>, dt: number): void;
  update(dt: number, actors?: Array<Record<string, any>> | null): void;
  reset(): void;
  dispose(): void;
}

export class DeferredBloodStains {
  readonly mesh: THREE.Mesh;
  readonly geo: THREE.InstancedBufferGeometry;
  readonly material: THREE.ShaderMaterial;
  readonly max: number;
  n: number;
  constructor(opts: {
    scene: THREE.Scene;
    camera: THREE.Camera;
    waterFrame: { snapshot: { depthTexture: THREE.Texture }; size: THREE.Vector2; ready: { value: number }; capture?: (r: THREE.WebGLRenderer, c: THREE.Camera) => void };
    sampleGround: (x: number, z: number, fromY: number, maxDrop: number) => { point: THREE.Vector3; normal: THREE.Vector3 } | null;
    bloodPool?: BloodPool | null;
    max?: number;
  });
  splatter(point: THREE.Vector3, outward: THREE.Vector3, strength?: number): boolean;
  land(p: THREE.Vector3, radius: number, amount: number, delay?: number, reach?: number): boolean;
  place(point: THREE.Vector3, normal: THREE.Vector3, radius: number, amount: number): boolean | number;
  add(point: THREE.Vector3, normal: THREE.Vector3, radius: number): number;
  update(dt: number): void;
  reset(): void;
  dispose(): void;
}

export class SkinnedBodyBlood {
  readonly materials: string[];
  readonly max: number;
  count: number;
  constructor(
    modelRoot: THREE.Object3D,
    opts?: {
      max?: number;
      mobile?: boolean;
      bodyMaterialPattern?: RegExp;
      furMaterialPattern?: RegExp | null;
      getAttackerPosition?: (() => THREE.Vector3 | null) | null;
    },
  );
  hit(worldPoint: THREE.Vector3, strength?: number, attackerPos?: THREE.Vector3 | null): any;
  update(dt: number): void;
  reset(): void;
}

// v0.6.0 — Multi-encounter Director, Procedural Arena Biomes, Boss Rush Gauntlet & Boss Mechanics Plugins
export function inferLocomotionClips(animator: any): {
  idleClip: string | null;
  locoFreeClips: string[];
  locoLockClips: string[];
  /** In-place gait clips (no root motion) with the local direction their name implies (+z forward, +x left). */
  gaitClips: Array<{ name: string; dx: number; dz: number }>;
};

export function disposeObject3D(root: THREE.Object3D | null | undefined): void;

export const BIOME_THEMES: Record<string, Record<string, any>>;

export class ProceduralArenaBuilder {
  static build(opts?: {
    biome?: string;
    radius?: number;
    seed?: number;
    pillarCount?: number;
    playerStartZ?: number;
    bossStartZ?: number;
  }): {
    arenaGltf: { scene: THREE.Group };
    collisionGeometry: THREE.BufferGeometry;
    arenaJson: Record<string, any>;
  };
}

export class EncounterProgressStore {
  key: string;
  records: Record<string, { clears: number; bestSec: number | null; coachClears: number }>;
  constructor(storageKey?: string);
  recordVictory(encounterId: string, durationSec?: number, opts?: { coach?: boolean }): any;
  isCleared(encounterId: string): boolean;
  getRecord(encounterId: string): { clears: number; bestSec: number | null; coachClears: number } | null;
  summary(totalEncounters?: number): { cleared: number; total: number; totalKills: number };
  reset(): void;
}

/** Camera framing and a face-to-face start point scaled to the boss's collision-capsule height; returns that height. */
export function frameBossDuel(
  world: CombatWorld,
  player: Actor,
  boss: Actor,
  camera?: Record<string, any> | null,
  opts?: { placePlayer?: boolean },
): number;

export class EncounterDirector {
  engine: Action3DEngine;
  progress: EncounterProgressStore;
  activeEncounterId: string | null;
  activeArenaKey: string | null;
  gauntletQueue: string[];
  gauntletIndex: number;
  readonly inGauntlet: boolean;
  constructor(
    engine: Action3DEngine,
    opts?: {
      progress?: EncounterProgressStore;
      createPlayer?: ((ctx: { engine: Action3DEngine; world: CombatWorld; assets: Record<string, any> }) => Promise<Actor> | Actor) | null;
      setupWorldSystems?: ((ctx: { engine: Action3DEngine; world: CombatWorld; assets: Record<string, any>; arenaKey: string }) => void) | null;
      sharedManifest?: any[];
      sharedGroupId?: string;
      warmUp?: boolean;
    },
  );
  ensureSharedLoaded(onProgress?: ((p: any) => void) | null): Promise<Record<string, any>>;
  loadArena(arenaSpec?: Record<string, any>, onProgress?: ((p: any) => void) | null): Promise<string>;
  startEncounter(encounterId: string, opts?: { mode?: string; coach?: boolean; onProgress?: ((p: any) => void) | null }): Promise<{ mod: any; bosses: Actor[]; entry: any }>;
  startGauntlet(encounterIds: string[], opts?: Record<string, any>): Promise<any>;
  advanceGauntlet(opts?: Record<string, any>): Promise<any>;
  dispose(): void;
}

export class HitCountArmorPlugin { [key: string]: any; constructor(opts?: Record<string, any>); }
export class DirectionalBlockPlugin { [key: string]: any; constructor(opts?: Record<string, any>); }
export class StealthStepPlugin { [key: string]: any; constructor(opts?: Record<string, any>); }
export class PhaseTransitionPlugin { [key: string]: any; constructor(opts?: Record<string, any>); }
export class PartnerEnragePlugin { [key: string]: any; constructor(opts?: Record<string, any>); }
export function buffIdsWithStates(data: Record<string, any>, states: string[]): string[];
export function createBuffStateMechanics(
  data: Record<string, any>,
  opts?: { noLockStates?: string[]; immuneStates?: string[]; blockStates?: string[]; clips?: Record<string, any> | null },
): Array<StealthStepPlugin | DirectionalBlockPlugin>;

// Paper-technique implementations (TODO.md) — shared WebGL2 ray-tracing scene (B1)
export const GPU_SCENE_BVH_GLSL: string;
export interface GpuSceneHit {
  distance: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  faceIndex: number;
}
export class GpuSceneBVH {
  readonly geometry: THREE.BufferGeometry | null;
  readonly bvh: MeshBVH | null;
  readonly bounds: THREE.Box3;
  readonly triangleCount: number;
  readonly vertexCount: number;
  readonly uniformStruct: MeshBVHUniformStruct;
  readonly uniforms: {
    sceneBvh: { value: MeshBVHUniformStruct };
    sceneBvhNormal: { value: FloatVertexAttributeTexture };
    sceneBvhAlbedo: { value: FloatVertexAttributeTexture };
    sceneBvhEmissive: { value: FloatVertexAttributeTexture };
  };
  constructor(opts?: { defaultRoughness?: number; targetLeafSize?: number });
  build(roots: THREE.Object3D | THREE.Object3D[], opts?: { filter?: ((mesh: THREE.Mesh) => boolean) | null; dynamic?: ((mesh: THREE.Mesh) => boolean) | null }): this;
  update(): boolean;
  raycastFirst(origin: THREE.Vector3, direction: THREE.Vector3, target?: GpuSceneHit): GpuSceneHit | null;
  dispose(): void;
}

// F7 Improving Curl Noise (Bærentzen et al. 2025) + BF9 Bridson curl noise
type NumOut = ArrayLike<number> & { [i: number]: number };
export interface ImplicitBound {
  sdf(x: number, y: number, z: number, outGrad: number[] | Float64Array): number;
  glsl?: string;
  center?: number[];
  radius?: number;
}
export interface FlowNoiseOptions {
  frequency?: number;
  amplitude?: number;
  octaves?: number;
  lacunarity?: number;
  gain?: number;
  seed?: number;
  anisotropy?: number[] | THREE.Vector3;
  timeScale?: number;
  flow?: number[] | THREE.Vector3;
  flowOrigin?: number[] | THREE.Vector3;
  bound?: ImplicitBound | null;
  boundWidth?: number;
}
export interface VectorField3 {
  frequency: number;
  amplitude: number;
  evalsPerSample: number;
  sample<T extends NumOut>(x: number, y: number, z: number, t: number, out: T): T;
}
export class DivFreeNoiseField implements VectorField3 {
  constructor(opts?: FlowNoiseOptions);
  frequency: number;
  amplitude: number;
  evalsPerSample: number;
  timeScale: number;
  bound: ImplicitBound | null;
  boundWidth: number;
  uniforms: Record<string, THREE.IUniform>;
  readonly glsl: string;
  sample<T extends NumOut>(x: number, y: number, z: number, t: number, out: T): T;
  potentials<T extends NumOut>(x: number, y: number, z: number, t: number, out: T): T;
  reproject(pos: Float32Array | Float64Array, offset: number, tau1: number, tau2: number, t: number, iterations?: number, maxStep?: number): void;
  setFlow(flow: number[] | THREE.Vector3): this;
  updateUniforms(t?: number): Record<string, THREE.IUniform>;
}
export class BridsonCurlNoiseField implements VectorField3 {
  constructor(opts?: FlowNoiseOptions);
  frequency: number;
  amplitude: number;
  evalsPerSample: number;
  sample<T extends NumOut>(x: number, y: number, z: number, t: number, out: T): T;
}
export const DIVFREE_NOISE_GLSL: string;
export function gradientNoise3(x: number, y: number, z: number, seed: number, out: NumOut, offset?: number): number;
export function fbmNoise3(x: number, y: number, z: number, seed: number, octaves: number, lacunarity: number, gain: number, out: NumOut, offset?: number): number;
export function hashSeed(seed: number): number;
export function sphereSdf(cx: number, cy: number, cz: number, radius: number): ImplicitBound;
export function roundedBoxSdf(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, round?: number): ImplicitBound;
export function computeIsoValues<T extends Float32Array | Float64Array>(field: DivFreeNoiseField, pos: Float32Array | Float64Array, count: number, t: number, iso: T, stride?: number, offset?: number): T;
export function advectPoints(
  field: VectorField3,
  pos: Float32Array | Float64Array,
  count: number,
  t: number,
  dt: number,
  opts?: { order?: 1 | 2 | 3; substeps?: number; reproject?: boolean; reprojectIters?: number; iso?: Float32Array | Float64Array | null; strength?: number; stride?: number; offset?: number },
): void;
export function attachDivFreeFlow(
  vfxSystem: { addUpdater(fn: (vfx: unknown, dt: number) => void): () => void; layers?: Record<string, { pos: Float32Array; n: number }> },
  opts: { layers: Array<string | { pos: Float32Array; n: number }> | string; field: VectorField3; strength?: number; order?: 1 | 2 | 3; substeps?: number; reproject?: boolean; timeScale?: number },
): () => void;

// F12 Mixwell (James & James 2026)
type V2Out = number[] | Float64Array;
export const MIXWELL_MASK_FACTOR: number;
export const MIXWELL_MAX_STEPS: number;
export const MIXWELL_STROKE: Readonly<{ SEGMENT: 0; LINE: 1; NONPAREIL: 2; GELGIT: 3; TRIWAVE: 4 }>;
export const MIXWELL_PATTERNS: Readonly<{ marble: 0; checker: 1; blood: 2; sigil: 3 }>;
export const MIXWELL_GLSL: string;
export function mixwellBrushMatrix(rx: number, ry: number, eps: number, out: V2Out): V2Out;
export function mixwellVelocity(px: number, py: number, tipX: number, tipY: number, tipVx: number, tipVy: number, eps: number, out: V2Out): V2Out;
export function rdSegmentRaw(px: number, py: number, eps: number, ax: number, ay: number, bx: number, by: number, out: V2Out, alpha?: number): V2Out;
export function rdSegment(px: number, py: number, eps: number, ax: number, ay: number, bx: number, by: number, out: V2Out, alpha?: number, maskFactor?: number): V2Out;
export function maxwellDrift1D(height: number, r: number): number;
export function maxwellDrift1DExact(height: number, r: number): number;
export function rdLine(px: number, py: number, r: number, dx: number, dy: number, out: V2Out): V2Out;
export function rdNonpareil(px: number, py: number, r: number, dx: number, dy: number, gap: number, nPasses: number, out: V2Out): V2Out;
export function rdGelGit(px: number, py: number, r: number, dx: number, dy: number, gap: number, nPasses: number, out: V2Out): V2Out;
export function rdTriWave(px: number, py: number, r: number, dx: number, dy: number, L: number, A: number, broken: boolean, dashed: boolean, out: V2Out, alpha?: number, maskFactor?: number): V2Out;
export function rdTriWaveComb(px: number, py: number, r: number, dx: number, dy: number, L: number, A: number, broken: boolean, dashed: boolean, gap: number, out: V2Out, alpha?: number, maskFactor?: number): V2Out;
export class MixwellStrokeList {
  constructor(opts?: { capacity?: number; alpha?: number; maskFactor?: number });
  capacity: number;
  count: number;
  alpha: number;
  maskFactor: number;
  data: Float32Array;
  texture: THREE.DataTexture;
  uniforms: Record<string, THREE.IUniform>;
  addSegment(ax: number, ay: number, bx: number, by: number, eps: number): number;
  addPolyline(points: number[], eps: number, maxSegment?: number): this;
  addLine(px: number, py: number, dx: number, dy: number, eps: number): number;
  addNonpareil(ox: number, oy: number, dx: number, dy: number, eps: number, gap: number, nPasses?: number): number;
  addGelGit(ox: number, oy: number, dx: number, dy: number, eps: number, gap: number, nPasses?: number): number;
  addTriWave(ox: number, oy: number, dx: number, dy: number, eps: number, L: number, A: number, opts?: { combGap?: number; broken?: boolean; dashed?: boolean }): number;
  clear(): void;
  rdf(index: number, px: number, py: number, out: V2Out): V2Out;
  composeRdf(px: number, py: number, out: V2Out, lo?: number, hi?: number): V2Out;
  forwardDrift(px: number, py: number, out: V2Out, lo?: number, hi?: number): V2Out;
  dispose(): void;
}
export function pixelAlignedPeriod(T: number): number;
export function composePeriodicDriftMaps(
  passes: Array<{ rdf: (x: number, y: number, out: Float64Array) => unknown; period?: [number, number] }>,
  width: number,
  height: number,
): { dx: Float32Array; dy: Float32Array; evals: number; domains: Array<[number, number]> };
export class MixwellMarbling {
  constructor(opts?: {
    width?: number;
    height?: number;
    size?: [number, number];
    source?: THREE.Texture | null;
    pattern?: "marble" | "checker" | "blood" | "sigil";
    strokes?: MixwellStrokeList;
    capacity?: number;
    mode?: "rdf" | "resample";
    samples?: number;
    type?: THREE.TextureDataType;
  });
  strokes: MixwellStrokeList;
  mode: "rdf" | "resample";
  samples: number;
  material: THREE.ShaderMaterial;
  uniforms: Record<string, THREE.IUniform>;
  /** Re-read every frame: in "resample" mode the backing render target changes after each stroke. */
  readonly texture: THREE.Texture;
  readonly size: THREE.Vector2;
  setPattern(name: "marble" | "checker" | "blood" | "sigil"): void;
  setSource(texture: THREE.Texture | null): void;
  setMode(mode: "rdf" | "resample"): void;
  invalidate(): void;
  reset(clearStrokes?: boolean): void;
  render(renderer: THREE.WebGLRenderer): boolean;
  dispose(): void;
}

// F1 Spatiotemporal FLIP (Braun et al. 2026) + BF4 FLIP / PIC / APIC
export interface FlipFluidOptions {
  nx: number;
  ny: number;
  nz: number;
  dx?: number;
  origin?: number[];
  maxParticles?: number;
  method?: "flip" | "stflip" | "naive";
  kernel?: "trilinear" | "poly6";
  temporal?: "none" | "st" | "naive";
  surface?: "cells" | "gfm" | "phase";
  transfer?: "flip" | "pic" | "apic";
  flipRatio?: number;
  jitter?: number;
  adaptiveJitter?: boolean;
  etaPhi?: number;
  densityRatio?: number;
  ppc?: number;
  gravity?: number[];
  localCfl?: number;
  pcgTolerance?: number;
  pcgMaxIterations?: number;
  surfaceRadius?: number;
  rng?: () => number;
  /** Liquid density for rigid-body buoyancy (0 disables buoyancy). */
  fluidDensity?: number;
  dragCoefficient?: number;
  /** Extra rotational damping of submerged bodies on top of the per-sample drag torque (default 0). */
  angularDrag?: number;
  /** Apply buoyancy at the centre of buoyancy (torque); false applies it at the centre of mass (default true). */
  buoyancyTorque?: boolean;
  /** Added-mass coefficient C_a (default 0.5): keeps explicit buoyancy from launching light bodies. */
  addedMassCoefficient?: number;
  foamSpawnSpeed?: number;
  foamDecayRate?: number;
  maxSpeed?: number;
}
/** Two-way coupling target: bodies overlapping the domain become moving solids; dynamic bodies get buoyancy + drag. */
export interface FlipFluidStepOptions {
  rigidWorld?: AvbdRigidWorld | { bodies: any[] } | null;
  forceWeight?: number;
}
export interface FlipFluidDiagnostics {
  particleCount: number;
  foamParticles: number;
  gridDims: [number, number, number];
  maxResidualDivergence: number;
  outOfBounds: number;
  hasNaN: boolean;
  kineticEnergy: number;
}
export class FlipFluid {
  constructor(opts: FlipFluidOptions);
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly dx: number;
  readonly origin: Float64Array;
  count: number;
  positions: Float32Array;
  velocities: Float32Array;
  timeOffsets: Float32Array;
  phases: Uint8Array;
  renderPositions: Float32Array;
  label: Uint8Array;
  phi: Float32Array;
  solid: Uint8Array;
  /** `addSolidBox` obstacles (`solid` = these ∪ rasterised rigid bodies). */
  staticSolid: Uint8Array;
  /** Index into `rigidWorld.bodies` of the body occupying each cell (-1 = none). */
  cellBody: Int32Array;
  /** Prescribed normal velocity on closed faces per axis (moving rigid bodies; 0 for walls). */
  solidVel: Float32Array[];
  /** Whitecap / spray intensity per particle in [0, 1] (rendering only). */
  foam: Float32Array;
  /** Simulation domain (may extend past the requested `boundsMax` of `fromBounds`). */
  readonly boundsMin: Float64Array;
  readonly boundsMax: Float64Array;
  readonly maxParticles: number;
  fluidDensity: number;
  dragCoefficient: number;
  angularDrag: number;
  buoyancyTorque: boolean;
  addedMassCoefficient: number;
  foamSpawnSpeed: number;
  foamDecayRate: number;
  maxSpeed: number;
  static fromBounds(opts: { boundsMin: number[]; boundsMax: number[]; cellSize: number } & Omit<FlipFluidOptions, "nx" | "ny" | "nz" | "dx" | "origin">): FlipFluid;
  time: number;
  stepCount: number;
  lastDt: number;
  ppc: number;
  stats: {
    pcgIterations: number;
    pcgResidual: number;
    liquidCells: number;
    clampedFraction: number;
    maxSpeed: number;
    /** Particles `addParticleBox` could not seed because `maxParticles` was reached (warned once). */
    droppedParticles: number;
    ms: { p2g: number; surface: number; project: number; g2p: number; advect: number; total: number };
  };
  addSolidBox(min: number[], max: number[]): this;
  clearSolids(): this;
  addParticleBox(min: number[], max: number[], opts?: { velocity?: number[]; ppc?: number; phase?: "liquid" | "air" }): this;
  reset(): this;
  maxParticleSpeed(): number;
  /** Substeps to `cflTarget`; couples `rigidWorld` every substep (step the rigid world once with `frameDt` yourself). */
  advanceFrame(frameDt: number, cflTarget?: number, opts?: { rigidWorld?: AvbdRigidWorld | { bodies: any[] } | null }): number;
  /** One substep; with `rigidWorld`, step the rigid world yourself with the same `dt`. */
  step(dt: number, opts?: FlipFluidStepOptions): this;
  applyWaveImpulse(center: ArrayLike<number>, impulseVel: ArrayLike<number>, radius?: number): this;
  syncInstancedMesh(mesh: THREE.InstancedMesh, opts?: { baseRadius?: number; deepColor?: number[]; crestColor?: number[]; foamColor?: number[] }): void;
  diagnostics(): FlipFluidDiagnostics;
  sampleVelocity<T extends NumOut>(x: number, y: number, z: number, out: T): T;
  getRenderPositions(out?: Float32Array): Float32Array;
}
export function stflipTemporalKernel(tau: number): number;

// BF1 Stable Fluids / Visual Simulation of Smoke on the GPU
export interface SmokeEmitter { x: number; y: number; radius: number; density: number; temperature: number; vx: number; vy: number; enabled: boolean }
export class GpuSmoke2D {
  constructor(
    renderer: THREE.WebGLRenderer,
    opts?: {
      width?: number;
      height?: number;
      openTop?: boolean;
      pressureIterations?: number;
      warmStart?: boolean;
      vorticity?: number;
      buoyancyAlpha?: number;
      buoyancyBeta?: number;
      ambient?: number;
      velocityDissipation?: number;
      densityDissipation?: number;
      temperatureDissipation?: number;
      smokeColor?: number[];
      smokeOpacity?: number;
      fireGain?: number;
      fireThreshold?: number;
    },
  );
  readonly width: number;
  readonly height: number;
  readonly texture: THREE.Texture;
  readonly display: THREE.WebGLRenderTarget;
  emitters: SmokeEmitter[];
  obstacleMask: Uint8Array;
  pressureIterations: number;
  warmStart: boolean;
  time: number;
  lastStepMs: number;
  velocityDissipation: number;
  densityDissipation: number;
  temperatureDissipation: number;
  vorticity: number;
  buoyancyAlpha: number;
  buoyancyBeta: number;
  addEmitter(emitter: Partial<SmokeEmitter> & { x: number; y: number }): SmokeEmitter;
  setObstacleCircle(cx: number, cy: number, r: number, solid?: boolean): this;
  setObstacleRect(x0: number, y0: number, x1: number, y1: number, solid?: boolean): this;
  clearObstacles(): this;
  updateObstacles(): this;
  clear(): this;
  advect(dt: number): this;
  applyForces(dt: number): this;
  project(iterations?: number): this;
  shade(): this;
  step(dt: number): this;
  readVelocity(out?: Float32Array): Float32Array;
  readScalars(out?: Float32Array): Float32Array;
  readPressure(out?: Float32Array): Float32Array;
  readDivergence(out?: Float32Array): Float32Array;
  dispose(): void;
}
export function cpuProjectReference(
  vel: Float32Array,
  obstacleMask: Uint8Array,
  width: number,
  height: number,
  opts?: { openTop?: boolean; iterations?: number; p0?: Float32Array | null },
): { velocity: Float32Array; pressure: Float32Array; divergence: Float32Array };
export function macDivergence(vel: Float32Array, obstacleMask: Uint8Array, width: number, height: number, openTop?: boolean): { rms: number; max: number };

// A2 Ray Tracing Massive Amounts of Animated Geometry (Gruen et al. 2026)
export interface TetCageOptions { resolution?: number; voxelSize?: number; epsilon?: number; targetLeafSize?: number }
export class TetCage {
  constructor(geometry: THREE.BufferGeometry, opts?: TetCageOptions);
  voxelSize: number;
  grid: number[];
  vertexCount: number;
  tetCount: number;
  restVertices: Float32Array;
  tetVerts: Uint32Array;
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
  blas: MeshBVH[];
  sourceTriangles: Uint32Array[];
  stats: { sourceTriangles: number; voxels: number; tets: number; cageVertices: number; clippedTriangles: number; clippedVertices: number; blasBytes: number; buildMs: number };
}
export interface TetCageHit { distance: number; point: THREE.Vector3; normal: THREE.Vector3; faceIndex: number; instance: number; object: THREE.Mesh; tet: number }
export class TetCageRaycaster {
  constructor();
  static fromSkinnedMesh(mesh: THREE.SkinnedMesh, cageOptions?: TetCageOptions): TetCageRaycaster;
  instances: { mesh: THREE.Mesh; cage: TetCage; tetOffset: number; cageWorld: Float32Array }[];
  tetCount: number;
  lastUpdateMs: number;
  readonly memoryBytes: { shared: number; perInstance: number; top: number; total: number };
  add(mesh: THREE.Mesh, cage?: TetCage | null, cageOptions?: TetCageOptions): number;
  clear(): void;
  update(): this;
  raycastFirst(origin: THREE.Vector3, direction: THREE.Vector3, far?: number, target?: TetCageHit): TetCageHit | null;
  getBounds(target?: THREE.Box3): THREE.Box3;
}

// A4 Common Subtree Merging Compressed Opacity Micromaps (Chernaik et al. 2026), applied to 1-bit alpha masks
export const ALPHA_MASK_DAG_GLSL: string;
export interface EncodedAlphaMaskDag { words: Uint32Array; root: number; levels: number; width: number; height: number; side?: number }
export class AlphaMaskDag {
  constructor(encoded: EncodedAlphaMaskDag);
  static fromAlpha(alpha: ArrayLike<number>, width: number, height: number, opts?: { threshold?: number; stride?: number; offset?: number }): AlphaMaskDag;
  words: Uint32Array;
  root: number;
  levels: number;
  width: number;
  height: number;
  side: number;
  maxLevel: number;
  texture: THREE.DataTexture | null;
  uniforms: Record<string, THREE.IUniform>;
  readonly byteLength: number;
  readonly bitsPerTexel: number;
  sample(x: number, y: number): 0 | 1;
  coverage(x: number, y: number, level: number): number;
  getTexture(): THREE.DataTexture;
  dispose(): void;
}
/** `mode`: "dither" (stochastic discard, like alphaHash), "threshold" (discard < 0.5, like alphaTest), "alpha" (coverage into alpha, no discard). */
export function patchAlphaMaskDagMaterial<M extends THREE.Material>(
  material: M,
  dag: AlphaMaskDag,
  opts?: { mode?: "dither" | "threshold" | "alpha"; lodBias?: number; flipY?: boolean },
): M;

// A1 Memory-Efficient BVHs with Merged Nodes (Haydel et al. 2026)
export const MERGED_NODE_BVH_GLSL: string;
export const MERGED_SCENE_BVH_GLSL: string;
export interface BvhFetchStats { texels: number; bytes: number; nodeBlocks: number; primBlocks: number; triangleTests: number }
export class MergedNodeBVH {
  constructor(opts?: { mergeNodes?: boolean; mergeLeaves?: boolean });
  static fromSceneBVH(tracer: GpuSceneBVH, opts?: { mergeNodes?: boolean; mergeLeaves?: boolean }): MergedNodeBVH;
  build(geometry: THREE.BufferGeometry): this;
  nodeWords: Uint32Array;
  primWords: Uint32Array;
  primIds: Uint32Array;
  nodeBlockCount: number;
  primBlockCount: number;
  triangleCount: number;
  stats: {
    triangles: number;
    nodeBlocks: number;
    primBlocks: number;
    nodesPerBlock: number;
    trisPerPrimBlock: number;
    nodeBytes: number;
    primBytes: number;
    primIdBytes: number;
    bytesPerTriangle: number;
    msahBytesPerRay: number;
    buildMs: number;
    textureBytes: number;
    primIdTextureBytes: number;
  } | null;
  uniforms: { mnbNodes: THREE.IUniform; mnbPrims: THREE.IUniform; mnbPrimIds: THREE.IUniform; mnbPrimVerts: THREE.IUniform };
  raycastFirst(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    opts?: { tMax?: number; anyHit?: boolean; stats?: BvhFetchStats | null },
  ): { distance: number; triangle: number; vertices: [number, number, number]; barycoord: number[]; side: number } | null;
  dispose(): void;
}
export function traceMeshBVHTextures(
  struct: MeshBVHUniformStruct,
  origin: THREE.Vector3,
  direction: THREE.Vector3,
  stats?: { texels: number; bytes: number; triangleTests: number } | null,
): { distance: number; triangle: number } | null;
export function meshBVHTextureBytes(struct: MeshBVHUniformStruct): { bounds: number; contents: number; index: number; position: number; total: number };

// M3 Evaluating and Sampling Glinty NDFs in Constant Time (Kemppinen et al. 2025)
export interface GlintOptions {
  ndf?: "ggx" | "beckmann";
  worldUv?: boolean;
  env?: boolean;
  density?: number;
  microRoughness?: number;
  filterSigma?: number;
  anisotropy?: number;
  anisotropyRotation?: number;
  uvScale?: number;
  seed?: number;
  colorMix?: number;
  colorA?: THREE.ColorRepresentation;
  colorB?: THREE.ColorRepresentation;
  maxNdf?: number;
}
export type GlintUniforms = Record<
  "uGlintN0" | "uGlintMicro" | "uGlintFilter" | "uGlintAniso" | "uGlintAnisoRot" | "uGlintUvScale" | "uGlintSeed" | "uGlintColorMix" | "uGlintMaxNdf",
  { value: number }
> & { uGlintColorA: { value: THREE.Color }; uGlintColorB: { value: THREE.Color } };
export function patchGlintMaterial(material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial, opts?: GlintOptions): GlintUniforms;
export function makeGlintUniforms(opts?: Omit<GlintOptions, "ndf" | "worldUv" | "env">): GlintUniforms;
export const GLINT_GLSL: string;
export class GlintNdfReference {
  constructor(params?: {
    density?: number;
    microRoughness?: number;
    filterSigma?: number;
    anisotropy?: number;
    seed?: number;
    ndf?: "ggx" | "beckmann";
    colorMix?: number;
    colorA?: number[];
    colorB?: number[];
  });
  out: Float64Array;
  smoothD(hx: number, hy: number, hz: number, alpha: number): number;
  mapT(hx: number, hy: number, hz: number, alpha: number): Float64Array;
  mapTinv(ux: number, uy: number, alpha: number): number[];
  footprint(st0x: number, st0y: number, st1x: number, st1y: number): { a: number; b: number; c: number; invDet: number; norm: number; level: number };
  evalNdf(uvx: number, uvy: number, hx: number, hy: number, hz: number, alpha: number, st0x: number, st0y: number, st1x: number, st1y: number): Float64Array;
}

// F13 Physics-Inspired Procedural Texturing of Extremely Deformable Surfaces (Kalinov et al. 2026)
export interface WaveTextureOptions {
  mode?: "spectrum" | "isotropy" | "advect";
  directions?: number;
  metric?: "derivative" | "attribute";
  frequency?: number;
  restScale?: number;
  sampleBase?: number;
  octaves?: number;
  colorA?: THREE.ColorRepresentation;
  colorB?: THREE.ColorRepresentation;
  emissive?: THREE.ColorRepresentation;
  emissivePower?: number;
  contrast?: number;
  roughnessA?: number;
  roughnessB?: number;
  bump?: number;
}
export type WaveTextureUniforms = Record<string, { value: number | THREE.Color }>;
export function patchDeformableWaveTexture(material: THREE.Material, opts?: WaveTextureOptions): WaveTextureUniforms;
export function makeWaveTextureUniforms(opts?: Omit<WaveTextureOptions, "mode" | "directions" | "metric">): WaveTextureUniforms;
export const WAVE_TEXTURE_GLSL: string;
export class WaveSurfaceMetric {
  constructor(geometry: THREE.BufferGeometry);
  attribute: THREE.BufferAttribute;
  update(): void;
}
export class StretchDeformer {
  constructor(geometry: THREE.BufferGeometry, opts?: { kind?: "putty" | "lava" | "sludge" | "uniform"; maxStretch?: number; period?: number; metric?: WaveSurfaceMetric | null });
  rest: Float32Array;
  stretch(t: number): number;
  apply(stretch: number): void;
  update(t: number): void;
}

// F2 Implicit Position-Based Fluids (Diaz et al. 2025) + BF2 PBF + BF3 DFSPH / Volume Maps + F3 Tube Maps (Nogina & Sellán 2026)
export interface FluidBoundaryOut { rho: number; gx: number; gy: number; gz: number; dist: number; nx: number; ny: number; nz: number }
export interface ShapeQueryOut { dist: number; nx: number; ny: number; nz: number; cx: number; cy: number; cz: number; H: number; K: number }
export interface FluidBoundary {
  evaluate(x: number, y: number, z: number, out: FluidBoundaryOut): boolean;
  query?(x: number, y: number, z: number, out: ShapeQueryOut): boolean;
  beginStep?(pos: Float64Array, count: number): void;
  evaluateCached?(i: number, x: number, y: number, z: number, out: FluidBoundaryOut): boolean;
  queryCached?(i: number, x: number, y: number, z: number, out: ShapeQueryOut): boolean;
  dispose?(): void;
}
export interface ParticleFluidStats {
  count: number;
  meanDensity: number;
  meanError: number;
  maxError: number;
  meanAbsDeviation: number;
  wallMeanDensity: number;
  wallCount: number;
  penetrations: number;
  minDistance: number;
  kinetic: number;
  potential: number;
  maxSpeed: number;
  finite: boolean;
}
export class ParticleFluid {
  constructor(opts?: {
    maxParticles?: number;
    particleRadius?: number;
    restDensity?: number;
    gravity?: THREE.Vector3;
    solver?: "ipbf" | "pbf" | "dfsph";
    iterations?: number;
    boundaries?: FluidBoundary[];
    viscosity?: number;
    maxNeighbors?: number;
    projectPenetration?: boolean;
    pbfRelaxation?: number;
    pbfArtificialPressure?: number;
    pbfArtificialPressureN?: number;
    pbfArtificialPressureDq?: number;
    ipbfCompliance?: number;
    ipbfDamping?: boolean;
    ipbfDampingCompliance?: number;
    ipbfDampingBeta?: number;
    ipbfRelaxation?: number;
    divergenceIterations?: number;
    tolerance?: number;
    divergenceTolerance?: number;
    rng?: () => number;
  });
  count: number;
  pos: Float64Array;
  vel: Float64Array;
  density: Float64Array;
  bDist: Float64Array;
  boundaries: FluidBoundary[];
  solver: "ipbf" | "pbf" | "dfsph";
  iterations: number;
  spacing: number;
  h: number;
  r: number;
  V: number;
  neighborOverflow: number;
  projections: number;
  stats: ParticleFluidStats;
  addParticle(x: number, y: number, z: number, vx?: number, vy?: number, vz?: number): number;
  addBlock(
    min: THREE.Vector3,
    max: THREE.Vector3,
    opts?: { spacing?: number; jitter?: number; velocity?: THREE.Vector3 | null; filter?: (x: number, y: number, z: number) => boolean },
  ): number;
  addBall(center: THREE.Vector3, radius: number, opts?: { compression?: number }): number;
  step(dt: number): void;
  measure(opts?: { wallBand?: number }): ParticleFluidStats;
  clear(): void;
  dispose(): void;
}
export class ParticleBoundary implements FluidBoundary {
  constructor(points: ArrayLike<number>, opts: { supportRadius: number; shape?: TubeMapShape | null; maxNeighbors?: number });
  static sampleShape(shape: TubeMapShape, opts: { spacing: number; min: THREE.Vector3; max: THREE.Vector3; supportRadius: number }): ParticleBoundary;
  count: number;
  points: Float64Array;
  evaluations: number;
  evaluate(x: number, y: number, z: number, out: FluidBoundaryOut): boolean;
  query(x: number, y: number, z: number, out: ShapeQueryOut): boolean;
  beginStep(pos: Float64Array, count: number): void;
}
export class VolumeMapBoundary implements FluidBoundary {
  constructor(
    shape: TubeMapShape,
    opts: { supportRadius: number; particleRadius: number; min: THREE.Vector3; max: THREE.Vector3; cellSize?: number; radial?: number; directions?: number },
  );
  buildMs: number;
  quadratureEvaluations: number;
  evaluate(x: number, y: number, z: number, out: FluidBoundaryOut): boolean;
  query(x: number, y: number, z: number, out: ShapeQueryOut): boolean;
}
export class SpatialHash {
  constructor(maxCount: number, cellSize: number);
  build(pos: Float64Array, count: number): void;
  query(pos: Float64Array, x: number, y: number, z: number, radius: number, out: Int32Array, exclude?: number): number;
}
export function spawnFluidSplashes(
  fluid: ParticleFluid,
  layer: SpriteLayer,
  opts?: { minSpeed?: number; maxDensity?: number; maxPerCall?: number; life?: number; size?: number; color?: number[] | null; rng?: () => number },
): number;
export function sphKernelW(r: number, h: number): number;
export function sphKernelDW(r: number, h: number): number;
export function sphKernelDDW(r: number, h: number): number;
export const TUBE_MAP_FACTOR: number;
export const TUBE_MAP_NORMALIZATION: number;
export function tubeMapBoundaryDensity(d: number, H: number, K: number, h: number, factor?: number, order?: 0 | 1 | 2): number;
export function tubeMapDensityAndDerivative(d: number, H: number, K: number, h: number, factor?: number, order?: 0 | 1 | 2, out?: { value: number; dDist: number }): number;
export function clampTubeCurvature(h: number, H: number, K: number, out?: { H: number; K: number }): { H: number; K: number };
export function cubicSplineW(r: number, h: number): number;
export function computeMeshCurvatures(positions: Float64Array, faces: Uint32Array): { H: Float64Array; K: Float64Array; normals: Float64Array; closed: boolean };
export function createBowlGeometry(opts?: { radius?: number; height?: number; segments?: number; rings?: number }): THREE.BufferGeometry;
export class TubeMapShape {
  static plane(point: THREE.Vector3, normal: THREE.Vector3): TubeMapShape;
  static sphere(center: THREE.Vector3, radius: number, opts?: { inside?: boolean }): TubeMapShape;
  static cylinder(point: THREE.Vector3, axis: THREE.Vector3, radius: number, opts?: { inside?: boolean }): TubeMapShape;
  static mesh(source: THREE.BufferGeometry | THREE.Mesh, opts?: { inside?: boolean; maxDistance?: number }): TubeMapShape;
  query(x: number, y: number, z: number, out: ShapeQueryOut, maxDistance?: number): boolean;
  signedDistance(x: number, y: number, z: number): number;
}
export class BoundaryDensityQuadrature {
  constructor(opts: { supportRadius: number; radial?: number; directions?: number; factor?: number; normalization?: number; kind?: "density" | "volume" });
  nodeCount: number;
  evaluate(sdf: (x: number, y: number, z: number) => number, x: number, y: number, z: number): number;
}
export class ClosestPointCache {
  constructor(shapes: TubeMapShape[]);
  begin(pos: Float64Array, count: number, maxDistance?: number): void;
  lookup(shape: number, i: number, x: number, y: number, z: number, out: ShapeQueryOut): boolean;
}
export class TubeMapBoundary implements FluidBoundary {
  constructor(opts: { supportRadius: number; order?: 0 | 1 | 2; factor?: number; normalization?: number; shapes?: TubeMapShape[]; cacheMargin?: number });
  h: number;
  shapes: TubeMapShape[];
  evaluations: number;
  add(shape: TubeMapShape): this;
  evaluate(x: number, y: number, z: number, out: FluidBoundaryOut): boolean;
  query(x: number, y: number, z: number, out: ShapeQueryOut): boolean;
  signedDistance(x: number, y: number, z: number): number;
  beginStep(pos: Float64Array, count: number): void;
  evaluateCached(i: number, x: number, y: number, z: number, out: FluidBoundaryOut): boolean;
  queryCached(i: number, x: number, y: number, z: number, out: ShapeQueryOut): boolean;
  referenceDensity(x: number, y: number, z: number, quadrature: BoundaryDensityQuadrature): number;
  dispose(): void;
}
export class TubeMapGrid implements FluidBoundary {
  constructor(boundary: TubeMapBoundary, opts: { min: THREE.Vector3; max: THREE.Vector3; cellSize?: number });
  nodeCount: number;
  bakeMs: number;
  evaluations: number;
  evaluate(x: number, y: number, z: number, out: FluidBoundaryOut): boolean;
  query(x: number, y: number, z: number, out: ShapeQueryOut): boolean;
  dispose(): void;
}

// M2 Efficient Fur and Hair Multiple Scattering Using Volumetric Approximation (Hu et al. 2026) + BM2 Dual Scattering
export interface HairCore { center: THREE.Vector3; radius: number; albedo: THREE.Color }
export class HairStrands {
  constructor(d: { positions: Float32Array; strandCount: number; vertsPerStrand: number; radius: number; core?: HairCore | null; thickness?: number; guideCount?: number });
  positions: Float32Array;
  strandCount: number;
  vertsPerStrand: number;
  radius: number;
  core: HairCore | null;
  thickness: number;
  guideCount: number;
  version: number;
  readonly segmentCount: number;
  markDirty(): void;
  computeBounds(target?: THREE.Box3): THREE.Box3;
  static furBall(opts?: {
    center?: THREE.Vector3;
    coreRadius?: number;
    furLength?: number;
    guideCount?: number;
    strandCount?: number;
    vertsPerStrand?: number;
    radius?: number;
    lean?: number;
    droop?: number;
    curl?: number;
    frizz?: number;
    clump?: number;
    coreAlbedo?: THREE.Color;
    rng?: () => number;
  }): HairStrands;
  static longHair(opts?: {
    center?: THREE.Vector3;
    headRadius?: number;
    length?: number;
    guideCount?: number;
    strandCount?: number;
    vertsPerStrand?: number;
    radius?: number;
    wave?: number;
    clump?: number;
    frizz?: number;
    coreAlbedo?: THREE.Color;
    rng?: () => number;
  }): HairStrands;
}
export function hairLongitudinalM(cosThetaI: number, cosThetaO: number, sinThetaI: number, sinThetaO: number, v: number): number;
export interface HairFiberParams { sigmaA?: number[]; betaM?: number; betaN?: number; alphaDeg?: number; eta?: number }
export class HairFiberBCSDF {
  constructor(params?: HairFiberParams);
  sigmaA: Float64Array;
  v: Float64Array;
  s: number;
  eta: number;
  betaM: number;
  betaN: number;
  alphaDeg: number;
  version: number;
  set(params?: HairFiberParams): this;
  static sigmaAFromMelanin(eumelanin: number, pheomelanin?: number, out?: number[]): number[];
  static sigmaAFromHairTone(tone: number, out?: number[]): number[];
  attenuation(sinThetaO: number, cosThetaO: number, h: number): Float64Array;
  evalLocal<T extends Float64Array | number[]>(sinThetaO: number, cosThetaO: number, sinThetaI: number, cosThetaI: number, phi: number, h: number, vExtra: number, out: T): T;
  sampleLocal(sinThetaO: number, cosThetaO: number, h: number, u0: number, u1: number, u2: number, u3: number, out: Float64Array): number;
  buildTables(n?: number, hSamples?: number, phiSamples?: number, spreadSamples?: number): { data: Float32Array; width: number; height: number };
}
export const HAIR_FIBER_GLSL: string;
export interface HairM2Params { a: number; c: number; gamma: number; octaves: number; forceScatterAtSurface?: boolean; occludeMedium?: boolean }
export const HAIR_M2_PRESETS: { fur: HairM2Params; hair: HairM2Params };
export class HairRenderer {
  constructor(
    renderer: THREE.WebGLRenderer,
    strands: HairStrands,
    opts?: {
      width?: number;
      height?: number;
      mode?: "single" | "dual" | "m2";
      fiber?: HairFiberBCSDF;
      domSize?: number;
      domBias?: number;
      volumeRes?: number;
      lightDir?: THREE.Vector3;
      lightIrradiance?: THREE.Color;
      ambient?: THREE.Color;
      densityFactors?: [number, number];
      m2?: Partial<HairM2Params>;
      temporal?: boolean;
      /** Frames of M2 history kept while only the light moves (default 4); camera / strand / size changes reset it. */
      lightMotionHistory?: number;
      spatial?: boolean;
      maxHistory?: number;
      rng?: () => number;
    },
  );
  mode: "single" | "dual" | "m2";
  fiber: HairFiberBCSDF;
  strands: HairStrands;
  lightDir: THREE.Vector3;
  lightIrradiance: THREE.Color;
  ambient: THREE.Color;
  densityFactors: number[];
  m2: HairM2Params;
  temporal: boolean;
  spatial: boolean;
  exposure: number;
  profile: boolean;
  historyLength: number;
  lightMotionHistory: number;
  timings: { gbuffer: number; dom: number; volume: number; shade: number; total: number };
  output: THREE.WebGLRenderTarget;
  gbuffer: THREE.WebGLRenderTarget;
  volumeTarget: THREE.WebGLRenderTarget;
  domLayerTarget: THREE.WebGLRenderTarget;
  lightCamera: THREE.OrthographicCamera;
  setSize(width: number, height: number): void;
  resetHistory(): void;
  render(camera: THREE.Camera): THREE.WebGLRenderTarget;
  present(target?: THREE.WebGLRenderTarget | null): void;
  dispose(): void;
}
export class HairPathReference {
  constructor(
    strands: HairStrands,
    opts?: {
      fiber?: HairFiberBCSDF;
      lightDir?: { x: number; y: number; z: number };
      lightIrradiance?: { r: number; g: number; b: number };
      environment?: { r: number; g: number; b: number };
      maxDepth?: number;
      rrDepth?: number;
      rng?: () => number;
    },
  );
  trace(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMin: number, tMax: number, exclude: number, anyHit: boolean): number;
  renderGBuffer(
    g0: Float32Array,
    g1: Float32Array,
    width: number,
    height: number,
    cameraPos: { x: number; y: number; z: number },
    spp: number,
    opts?: { maxDepth?: number; out?: Float32Array },
  ): Float32Array;
}

// BT1 per-pixel motion vectors (Mesh / InstancedMesh / SkinnedMesh) for temporal upscaling (`3a/t1`)
export function applyProjectionJitter(camera: THREE.Camera, jitterX: number, jitterY: number, width: number, height: number): void;
export function halton(index: number, base: number): number;
export function renderWithJitter(renderer: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera, jitterX: number, jitterY: number, width: number, height: number): void;
export class VelocityBuffer {
  constructor(renderer: THREE.WebGLRenderer, opts?: { width?: number; height?: number; shadowMask?: boolean; includeTransparent?: boolean });
  /** RGBA: (uvCurrent - uvPrevious).xy, linear view depth, dynamic flag. */
  readonly texture: THREE.Texture;
  readonly shadowTexture: THREE.Texture | null;
  target: THREE.WebGLRenderTarget;
  width: number;
  height: number;
  frame: number;
  setSize(width: number, height: number): void;
  reset(): void;
  render(scene: THREE.Scene, camera: THREE.Camera, jitterX?: number, jitterY?: number): THREE.Texture;
  renderShadowMask(scene: THREE.Scene, camera: THREE.Camera, jitterX?: number, jitterY?: number): THREE.Texture;
  dispose(): void;
}

// B2 ReSTIR DI + R2 Compatibility-Guided Neighbor Selection (Junkins et al. 2026) + R3 ReSTCV (Shi et al. 2026) + B3 ReSTIR GI
export interface ManyLightSource {
  position?: THREE.Vector3;
  x?: number;
  y?: number;
  z?: number;
  radius?: number;
  distance?: number;
  color?: THREE.Color | number[];
  intensity?: number;
  exponent?: number;
  decay?: number;
}
export class ManyLightBuffer {
  constructor(capacity?: number);
  readonly capacity: number;
  readonly texture: THREE.DataTexture;
  readonly prevTexture: THREE.DataTexture;
  readonly lightCount: number;
  readonly prevLightCount: number;
  allocate(): number;
  release(index: number): void;
  set(index: number, x: number, y: number, z: number, radius: number, r: number, g: number, b: number, exponent?: number): void;
  setFromArray(list: Array<ManyLightSource | THREE.PointLight>): void;
  commit(): void;
  dispose(): void;
}
export class ReSTIRGBuffer {
  constructor(width: number, height: number, opts?: { defaultRoughness?: number });
  /** MRT: world position, normal, albedo + roughness (current and previous frame). */
  current: THREE.WebGLRenderTarget;
  previous: THREE.WebGLRenderTarget;
  width: number;
  height: number;
  frame: number;
  setSize(width: number, height: number): void;
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void;
  dispose(): void;
}
export interface ReSTIRReuseOptions {
  temporal?: boolean;
  reprojection?: boolean;
  maxConfidence?: number;
  spatialPasses?: number;
  spatialNeighbors?: number;
  spatialRadius?: number;
  /** "compatibility" = R2 compatibility-guided neighbor selection. */
  neighborSelection?: "random" | "compatibility";
  compatibilityCandidates?: number;
  compatibilityOmega?: number;
  compatibilityBeta?: number;
  earlyStop?: boolean;
  /** Bitterli geometry rejection of spatial/temporal neighbors (also applied after R2 selection); default true. */
  geometryRejection?: boolean;
  outputType?: THREE.TextureDataType;
  rng?: () => number;
}
export class ReSTIRDirectLighting {
  constructor(
    renderer: THREE.WebGLRenderer,
    opts: ReSTIRReuseOptions & {
      tracer: GpuSceneBVH;
      /** Omit to let the instance own (and dispose) its own buffer. */
      lights?: ManyLightBuffer | null;
      gbuffer?: ReSTIRGBuffer | null;
      width?: number;
      height?: number;
      initialCandidates?: number;
      /** R3 ReSTCV spatio-temporal control variates (chromatic noise reduction). */
      controlVariates?: boolean;
    },
  );
  readonly tracer: GpuSceneBVH;
  lights: ManyLightBuffer;
  readonly ownsLights: boolean;
  gbuffer: ReSTIRGBuffer;
  output: THREE.WebGLRenderTarget;
  reference: THREE.WebGLRenderTarget;
  texture: THREE.Texture;
  render(scene: THREE.Scene, camera: THREE.Camera): THREE.Texture;
  setSize(width: number, height: number): void;
  resetHistory(): void;
  resetReference(): void;
  /** Accumulates the exact all-lights reference (with shadow rays); returns true once complete. */
  accumulateReference(lightsPerCall?: number): boolean;
  createCompositePass(opts?: { indirect?: ReSTIRGI | null; directIntensity?: number; indirectIntensity?: number; view?: "composite" | "direct" | "reference" }): ReSTIRCompositePass;
  dispose(): void;
}
export class ReSTIRCompositePass extends Pass {
  constructor(
    direct: ReSTIRDirectLighting,
    opts?: { indirect?: ReSTIRGI | null; directIntensity?: number; indirectIntensity?: number; view?: "composite" | "direct" | "reference" },
  );
  directIntensity: number;
  indirectIntensity: number;
}
export class ReSTIRGI {
  constructor(renderer: THREE.WebGLRenderer, opts: ReSTIRReuseOptions & { direct: ReSTIRDirectLighting; tracer?: GpuSceneBVH; lightCandidates?: number });
  output: THREE.WebGLRenderTarget;
  texture: THREE.Texture;
  render(): THREE.Texture;
  resetHistory(): void;
  dispose(): void;
}
export const RESTIR_COMMON_GLSL: string;
export const RESTIR_MAX_SPATIAL_NEIGHBORS: number;
export function createReSTIRTarget(width: number, height: number, count?: number, type?: THREE.TextureDataType, filter?: THREE.MagnificationTextureFilter): THREE.WebGLRenderTarget;
export function createReSTIRCommonUniforms(): Record<string, THREE.IUniform>;
export function updateReSTIRCommonUniforms(uniforms: Record<string, THREE.IUniform>, gbuffer: ReSTIRGBuffer, lights: ManyLightBuffer, frame: number, seed: number): void;
export function createReSTIRPassMaterial(body: string, uniforms: Record<string, THREE.IUniform>, extraGlsl?: string): THREE.ShaderMaterial;

// BG1 DDGI + G4 Mobile-DDGI (You et al. 2026) + G3 MobileRC locality-aware radiance cache (Yu et al. 2026)
export const DDGI_GLSL: string;
export const DDGI_PROBE_FRESHMAN: 0;
export const DDGI_PROBE_ACTIVE: 1;
export interface DdgiLight { position: THREE.Vector3; color: THREE.Color; intensity: number; isObject3D?: boolean; matrixWorld?: THREE.Matrix4; visible?: boolean }
export interface DdgiUpdateStats { probesUpdated: number; rays: number; freshman: number; prioritized: number; roundRobin: number; referenced: number; ms: number }
export class DdgiProbeVolume {
  constructor(opts: {
    tracer: GpuSceneBVH;
    origin?: THREE.Vector3;
    spacing?: THREE.Vector3 | number;
    counts?: [number, number, number];
    raysPerProbe?: number;
    irradianceTexels?: number;
    depthTexels?: number;
    hysteresis?: number;
    changeThreshold?: number;
    depthSharpness?: number;
    normalBias?: number;
    viewBias?: number;
    energyConservation?: number;
    maxRayDistance?: number;
    sky?: THREE.Color;
    lights?: Array<THREE.PointLight | DdgiLight>;
    /** Mobile-DDGI probes updated per frame; 0 (default) = every probe each frame (full DDGI). */
    budget?: number;
    policy?: "importance" | "roundRobin";
    refWeightMin?: number;
    centerWeightMin?: number;
    distanceThreshold?: number;
    importanceShare?: number;
    referenceGrid?: [number, number];
    rng?: () => number;
  });
  readonly probeCount: number;
  budget: number;
  policy: "importance" | "roundRobin";
  lights: Array<THREE.PointLight | DdgiLight>;
  hysteresis: number;
  changeThreshold: number;
  energyConservation: number;
  readonly states: Uint8Array;
  readonly referenced: Uint8Array;
  readonly importance: Float32Array;
  readonly selected: Uint8Array;
  readonly slots: Int32Array;
  readonly slotCount: number;
  readonly totalRays: number;
  readonly stats: DdgiUpdateStats;
  readonly uniforms: Record<string, THREE.IUniform>;
  readonly memoryBytes: number;
  update(renderer: THREE.WebGLRenderer, camera?: THREE.Camera | null): DdgiUpdateStats;
  selectProbes(camera?: THREE.Camera | null): number;
  markReferenced(camera: THREE.Camera): number;
  computeImportance(camera: THREE.Camera): Float32Array;
  setCenter(center: THREE.Vector3): boolean;
  /** Copies another volume's atlases, blend counts, probe states and tracking window (same grid layout). */
  copyFrom(source: DdgiProbeVolume, renderer: THREE.WebGLRenderer): this;
  probePosition(probe: number, target?: THREE.Vector3): THREE.Vector3;
  physicalIndex(lx: number, ly: number, lz: number): number;
  readIrradiance(renderer: THREE.WebGLRenderer, out?: Float32Array | null): Float32Array;
  irradianceAt(buffer: Float32Array, probe: number, dir: THREE.Vector3, target?: THREE.Vector3): THREE.Vector3;
  reset(): void;
  dispose(): void;
}
export function patchDdgiMaterial<T extends THREE.MeshStandardMaterial>(material: T, volume: { uniforms: Record<string, THREE.IUniform> }, opts?: { intensity?: number }): T;
export const RADIANCE_CACHE_SH_GLSL: string;
export class RadianceCacheSH {
  constructor(opts: {
    tracer: GpuSceneBVH;
    bounds?: THREE.Box3 | null;
    resolution?: number;
    lights?: Array<THREE.PointLight | DdgiLight>;
    sky?: THREE.Color;
    trainingPaths?: [number, number];
    trainingDepth?: number;
    selfTraining?: boolean;
    hMax?: number;
    emaAlpha?: number;
    diffuseEma?: boolean;
    learningRate?: number;
    rmsDecay?: number;
    maxBounces?: number;
    cacheBounce?: number;
    rng?: () => number;
  });
  readonly uniforms: Record<string, THREE.IUniform>;
  readonly voxels: number[];
  readonly vertexCount: number;
  readonly sampleCount: number;
  readonly frame: number;
  readonly trainSteps: number;
  readonly outputTarget: THREE.WebGLRenderTarget | null;
  readonly memoryBytes: { cache: number; training: number; accumulation: number; total: number };
  lights: Array<THREE.PointLight | DdgiLight>;
  maxBounces: number;
  cacheBounce: number;
  diffuseEma: boolean;
  emaAlpha: number;
  learningRate: number;
  hMax: number;
  setSize(width: number, height: number): void;
  train(renderer: THREE.WebGLRenderer, camera: THREE.Camera): { samples: number; trainMs: number; renderMs: number };
  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, opts?: { useCache?: boolean; accumulate?: boolean }): THREE.Texture;
  readTrainingError(renderer: THREE.WebGLRenderer): { relativeMse: number; samples: number };
  resetAccumulation(): void;
  resetCache(renderer: THREE.WebGLRenderer): void;
  dispose(): void;
}

// D1 Divide and Truncate (Chen, Hsu, Ayman, Macklin 2026); also opt-in `BoneChainPhysics({ collision })`
export const DAT_PLANAR: "planar";
export const DAT_ISOTROPIC: "isotropic";
type Vec3Out = ArrayLike<number> & { [i: number]: number };
export interface DatCollider {
  distance(x: number, y: number, z: number): number;
  distanceNormal(x: number, y: number, z: number, out: Vec3Out): number;
}
export class DatPlane implements DatCollider {
  constructor(opts?: { normal?: number[]; offset?: number });
  setOffset(offset: number): this;
  distance(x: number, y: number, z: number): number;
  distanceNormal(x: number, y: number, z: number, out: Vec3Out): number;
}
export class DatSphere implements DatCollider {
  constructor(opts?: { center?: number[]; radius?: number });
  set(x: number, y: number, z: number, radius?: number): this;
  distance(x: number, y: number, z: number): number;
  distanceNormal(x: number, y: number, z: number, out: Vec3Out): number;
}
export class DatCapsule implements DatCollider {
  constructor(opts?: { a?: number[]; b?: number[]; radius?: number });
  set(ax: number, ay: number, az: number, bx: number, by: number, bz: number, radius?: number): this;
  distance(x: number, y: number, z: number): number;
  distanceNormal(x: number, y: number, z: number, out: Vec3Out): number;
}
export class DatTriangleMesh implements DatCollider {
  constructor(opts: { geometry?: THREE.BufferGeometry; bvh?: MeshBVH; matrixWorld?: THREE.Matrix4 });
  distance(x: number, y: number, z: number): number;
  distanceNormal(x: number, y: number, z: number, out: Vec3Out): number;
  dispose(): void;
}
export interface DatStats { planes: number; pairs: number; truncated: number; pushed: number; minScale: number; inputNorm: number; outputNorm: number; inversionGuarded: number }
export class DivideAndTruncate {
  constructor(opts: {
    count: number;
    mode?: "planar" | "isotropic";
    relaxation?: number;
    queryRadius?: number;
    thickness?: number | Float32Array;
    colliders?: DatCollider[];
    triangles?: Uint32Array;
    edges?: Uint32Array;
    edgeEdge?: boolean;
    tets?: Uint32Array;
    points?: boolean;
    excludePair?: (i: number, j: number) => boolean;
    active?: Uint8Array;
    minVolumeRatio?: number;
  });
  stats: DatStats;
  detect(X: ArrayLike<number>): this;
  /** Truncates per-vertex displacements `D` (in place) so every vertex stays inside its exclusive region. */
  truncate(X: ArrayLike<number>, D: Float64Array | Float32Array): DatStats;
  project(X: ArrayLike<number>, P: Float64Array | Float32Array): DatStats;
  regionMargin(v: number, x: number, y: number, z: number, outNormal?: Vec3Out | null, halfSpacesOnly?: boolean): number;
  safeRotationFraction(
    P: ArrayLike<number>,
    verts: Int32Array,
    count: number,
    px: number,
    py: number,
    pz: number,
    ax: number,
    ay: number,
    az: number,
    angle: number,
    samples?: number,
    bisect?: number,
  ): number;
  radiusOf(v: number): number;
}
export function buildEdgesFromTriangles(triangles: Uint32Array): Uint32Array;
export function segmentPointDistance(ax: number, ay: number, az: number, bx: number, by: number, bz: number, px: number, py: number, pz: number): number;

// D2 Periodic Anderson Acceleration (Yang, Navkar, Deng 2026) on tetrahedral VBD (BD2) with Chebyshev (BD3)
export interface TetMesh { positions: Float32Array; tets: Uint32Array; dims: number[]; index(i: number, j: number, k: number): number }
export type VbdAccelerationMode = "none" | "chebyshev" | "paa";
/**
 * Chebyshev semi-iterative + periodic Anderson acceleration of a block-descent fixed-point iteration over `count`
 * 3-vectors. Per time step `begin(x)`; after each sweep `after(k, x, pinned)` (k = 1..K, edits x in place);
 * `sync(x)` after an external projection (DAT, OGC). `energy` enables a safeguard that keeps the plain sweep result
 * whenever a mix or Chebyshev step raises it.
 */
export class VbdAccelerator {
  constructor(
    count: number,
    opts?: { mode?: VbdAccelerationMode; rho?: number; period?: number; window?: number; mixing?: boolean; energy?: ((x: Float64Array) => number) | null },
  );
  count: number;
  mode: VbdAccelerationMode;
  rho: number;
  period: number;
  /** Anderson history window (capped at 2, as in the paper). */
  window: number;
  /** false keeps the PAA restart schedule without Anderson mixing (ablation). */
  mixing: boolean;
  energy: ((x: Float64Array) => number) | null;
  stats: { aaMixes: number; aaSkipped: number; aaRejected: number; chebRejected: number };
  begin(x: Float64Array): this;
  after(k: number, x: Float64Array, pinned?: ArrayLike<number> | null): boolean;
  sync(x: Float64Array): this;
}
export class VertexBlockDescent {
  constructor(opts: {
    positions: ArrayLike<number>;
    tets: Uint32Array;
    density?: number;
    mu?: number;
    lambda?: number;
    dt?: number;
    gravity?: number[];
    iterations?: number;
    acceleration?: "none" | "chebyshev" | "paa";
    rho?: number;
    period?: number;
    window?: number;
    stiffnessRamp?: boolean;
    rampBeta?: number;
    rampDecay?: number;
    rampFloor?: number;
    fixed?: Uint8Array;
    colliders?: DatCollider[];
    contactStiffness?: number;
    contactRadius?: number;
    friction?: number;
    frictionEps?: number;
    dat?: { mode?: "planar" | "isotropic"; relaxation?: number; queryRadius?: number; thickness?: number; inversion?: boolean; selfCollision?: boolean; detectEvery?: number } | null;
  });
  x: Float64Array;
  v: Float64Array;
  fixed: Uint8Array;
  iterations: number;
  energyTrace: Float64Array | null;
  /** Built from the constructor's `acceleration` / `rho` / `period` / `window`; change the mode at runtime here. */
  accelerator: VbdAccelerator;
  stats: { ms: number; aaMixes: number; aaSkipped: number; accelMs: number; elasticEnergy: number; iterations: number };
  step(): VertexBlockDescent["stats"];
  reset(positions?: ArrayLike<number>): this;
  setDat(opts: { mode?: "planar" | "isotropic"; relaxation?: number; queryRadius?: number; thickness?: number; inversion?: boolean; selfCollision?: boolean; detectEvery?: number } | null): this;
  elasticEnergy(x?: ArrayLike<number>): number;
  variationalEnergy(x?: ArrayLike<number>): number;
  invertedCount(x?: ArrayLike<number>): number;
}
export function createTetBox(opts?: { nx?: number; ny?: number; nz?: number; size?: number[]; center?: number[] }): TetMesh;
export function createTetCylinder(opts?: { radius?: number; height?: number; radialCells?: number; heightCells?: number; center?: number[] }): TetMesh;
export function extractSurfaceTriangles(tets: Uint32Array, positions?: ArrayLike<number> | null): Uint32Array;
export function signedTetVolume(P: ArrayLike<number>, a: number, b: number, c: number, d: number): number;

// D3 Real-Time Dissectible Deformable Models with Breakable Shape Constraints (Myers & McGraw 2026)
export const DEFAULT_TISSUE_PALETTE: number[][];
export function defaultTissue(u: number, v: number, w: number): number;
export interface BreakableBodyStats { ms: number; particlesPerMs: number; regions: number; ghosts: number; components: number; tornParticles: number; maxSpeed: number; kinetic: number }
export class BreakableShapeBody {
  constructor(opts?: {
    dims?: number[];
    size?: number[];
    center?: number[];
    occupancy?: (u: number, v: number, w: number) => boolean;
    tissue?: (u: number, v: number, w: number) => number;
    palette?: number[][];
    splatsPerCell?: number;
    alpha?: number;
    beta?: number;
    componentWeight?: number;
    iterations?: number;
    substeps?: number;
    gravity?: number[];
    damping?: number;
    tearThreshold?: number;
    colliders?: DatCollider[];
    dat?: boolean | { mode?: "planar" | "isotropic"; relaxation?: number };
    friction?: number;
  });
  count: number;
  realCount: number;
  x: Float64Array;
  v: Float64Array;
  ghost: Uint8Array;
  alive: Uint8Array;
  tearThreshold: number;
  mesh: THREE.Mesh | null;
  stats: BreakableBodyStats;
  readonly visibleSplats: number;
  step(dt: number): BreakableBodyStats;
  /** Blade = flat array of world-space triangles [ax, ay, az, bx, by, bz, cx, cy, cz, ...]; returns regions cut. */
  cut(blade: ArrayLike<number>): number;
  excise(classId: number, threshold?: number): number;
  particlesOfClass(classId: number, out?: number[]): number[];
  connectedComponents(): number;
  nearestParticle(x: number, y: number, z: number): number;
  pin(i: number, x: number, y: number, z: number): void;
  unpin(i: number): void;
  unpinAll(): void;
  updateSplats(): this;
  createSplatMesh(opts?: { lightDir?: number[] }): THREE.Mesh;
  dispose(): void;
}

// BV1 volume ray marcher + V5 Jackknife Transmittance and MIS Weight Estimation (Peters 2025)
export type VolumeEstimator = "naive" | "jackknife";
export interface VolumePointLight { position: THREE.Vector3; color: THREE.Color }
export class VolumeRaymarcher {
  constructor(opts?: {
    bounds?: THREE.Box3;
    density?: THREE.Data3DTexture | THREE.Data3DTexture[] | null;
    fps?: number;
    loop?: boolean;
    shape?: "sphere" | "fogBank" | "plume";
    densityScale?: number;
    noiseScale?: number;
    wind?: THREE.Vector3;
    coverage?: number;
    octaves?: number;
    /**
     * Default "naive": lower single-frame error. "jackknife" is 7–9x less biased once frames are accumulated
     * (TAA, captures, bakes) but ~1.8x noisier per frame.
     */
    estimator?: VolumeEstimator;
    steps?: number;
    lightSteps?: number;
    misSteps?: number;
    brickSize?: number;
    importanceSampling?: boolean;
    lightDirection?: THREE.Vector3;
    lightColor?: THREE.Color;
    ambient?: THREE.Color;
    albedo?: THREE.Color;
    anisotropy?: number;
    pointLights?: VolumePointLight[];
    seed?: number;
  });
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  readonly uniforms: Record<string, THREE.IUniform>;
  time: number;
  frames: THREE.Data3DTexture[] | null;
  frameIndex: number;
  sequenceTime: number;
  importanceSampling: boolean;
  setEstimator(mode: VolumeEstimator): void;
  /** Sample budgets are rounded down to even numbers (min 2) so naive and jackknife always cost the same. */
  setSteps(view: number, light?: number, mis?: number): void;
  setPointLights(list: VolumePointLight[]): void;
  setDepthTexture(depthTexture: THREE.DepthTexture | null): void;
  setImportanceSampling(on: boolean): void;
  setProcedural(opts?: { shape?: "sphere" | "fogBank" | "plume"; noiseScale?: number; coverage?: number; octaves?: number; wind?: THREE.Vector3 }): void;
  setDensityTexture(texture: THREE.Data3DTexture): void;
  /** Plays back baked density frames (e.g. offline smoke / fire sims) with linear blending between frames. */
  setDensitySequence(frames: THREE.Data3DTexture[], opts?: { fps?: number; loop?: boolean }): void;
  update(dt?: number): void;
  dispose(): void;
}
export function naiveTransmittance(tau: number): number;
/** UMVU estimate of exp(-tau) from two ~normal optical-depth estimates: exp(-(t0+t1)/2) cos((t0-t1)/2). */
export function jackknifeTransmittance(tau0: number, tau1: number): number;
export function naiveMisWeight(tau: number, numX: number, numY: number, denX: number, denY: number): number;
export function jackknifeMisWeight(tau0: number, tau1: number, numX: number, numY: number, denX: number, denY: number): number;
export interface VarianceAwareSegments { edges: Float64Array; importance: Float64Array; control: Float64Array }
export function buildVarianceAwareSegments(densityAt: (t: number) => number, tMax: number, segmentCount?: number, probes?: number): VarianceAwareSegments;
export function estimateOpticalDepths1D(
  densityAt: (t: number) => number,
  tMax: number,
  samplesPerEstimate: number,
  estimates?: 1 | 2,
  rng?: () => number,
  out?: Float64Array,
  segments?: VarianceAwareSegments | null,
): Float64Array;
export function estimateTransmittance1D(
  densityAt: (t: number) => number,
  tMax: number,
  sampleCount: number,
  estimator?: VolumeEstimator,
  rng?: () => number,
  segments?: VarianceAwareSegments | null,
): number;
export function computeBrickStatistics(data: ArrayLike<number>, dims: [number, number, number], brickSize?: number, scale?: number): { data: Float32Array; dims: [number, number, number] };
export function sampleDensityTexture(texture: THREE.Data3DTexture, u: number, v: number, w: number): number;
export function bakeSmokeSequence(opts?: { frames?: number; size?: number; rng?: () => number; rise?: number; octaves?: number; frequency?: number }): THREE.Data3DTexture[];
export const VOLUME_ESTIMATOR_GLSL: string;
export const VOLUME_DENSITY_GLSL: string;

// V4 Gabor Fields: Orientation-Selective LOD for Volume Rendering (Condor et al. 2026) + BV5 Gaussian-mixture baseline
export interface GaborKernelDesc {
  position?: THREE.Vector3 | number[];
  scale?: number | THREE.Vector3 | number[];
  rotation?: THREE.Quaternion | number[] | null;
  omega?: THREE.Vector3 | number[] | null;
  frequency?: number;
  weight?: number | null;
  amplitude?: number;
}
export class GaborKernelMixture {
  constructor(capacity?: number);
  count: number;
  mu: Float32Array;
  scale: Float32Array;
  quat: Float32Array;
  omega: Float32Array;
  weight: Float32Array;
  readonly gaussianCount: number;
  add(kernel?: GaborKernelDesc): number;
  isGabor(i: number): boolean;
  kernelValue(i: number, x: number, y: number, z: number): number;
  density(x: number, y: number, z: number): number;
  segmentIntegral(i: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, t0: number, t1: number): number;
  opticalDepth(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, t0: number, t1: number, filter?: ((i: number) => boolean) | null): number;
  extent(i: number, epsilon?: number, maxExtent?: number): number;
  halfExtents(i: number, E: number, out: number[]): number[];
  computeBounds(target?: THREE.Box3, E?: number): THREE.Box3;
}
export type GaborLodMode = "off" | "smooth" | "stochastic" | "hard";
export interface GaborSamplingOptions {
  frequency?: { mode?: "deterministic" | "powerLawCV"; beta?: number };
  orientation?: { mode?: "deterministic" | "threshold" | "importance"; threshold?: number; cull?: number };
}
export class GaborFieldVolume {
  constructor(
    mixture: GaborKernelMixture,
    opts?: {
      gridResolution?: number;
      lightResolution?: number;
      shadowKernels?: "base" | "all";
      levels?: number;
      orientationBins?: number;
      extentEpsilon?: number;
      kernelExtent?: number;
      lightDirection?: THREE.Vector3;
      lightColor?: THREE.Color;
      ambient?: THREE.Color;
      albedo?: THREE.Color;
      density?: number;
      anisotropy?: number;
      lod?: { mode?: GaborLodMode; bias?: number; band?: number };
      frequencySampling?: GaborSamplingOptions["frequency"];
      orientationSampling?: GaborSamplingOptions["orientation"];
    },
  );
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  readonly uniforms: Record<string, THREE.IUniform>;
  readonly bounds: THREE.Box3;
  cellEntries: number;
  mixture: GaborKernelMixture;
  rebuild(): void;
  bakeLight(): void;
  setLightDirection(dir: THREE.Vector3): void;
  setLod(opts?: { mode?: GaborLodMode; bias?: number; band?: number }): void;
  setSampling(opts?: GaborSamplingOptions): void;
  /** "ray" writes the traced object-space direction and opacity (for CPU cross-checks). */
  setOutputMode(mode: "color" | "stats" | "ray"): void;
  update(camera: THREE.PerspectiveCamera, viewportHeight: number): void;
  countActiveKernels(camera: THREE.PerspectiveCamera, viewportHeight: number, out?: { active: number; total: number; gaussians: number }): { active: number; total: number; gaussians: number };
  dispose(): void;
}
export function generateProceduralCloud(
  mixture?: GaborKernelMixture,
  opts?: {
    rng?: () => number;
    center?: number[] | THREE.Vector3;
    radius?: number;
    depth?: number;
    children?: number;
    surfaceGrid?: [number, number];
    frequency?: [number, number];
    gaborScale?: number;
    gaborAmplitude?: number;
    density?: number;
    flatten?: number;
    baseAnisotropy?: number;
  },
): GaborKernelMixture;
export function generateCloudField(opts?: { rng?: () => number; count?: number; size?: [number, number, number]; radius?: [number, number]; depth?: number; [key: string]: unknown }): GaborKernelMixture;
export function fitKernelMixture(
  target: { data: Float32Array; resolution: number; min?: number; max?: number },
  opts?: {
    count?: number;
    gaborCount?: number;
    gabor?: boolean;
    /** Signed residual Gaussians (default true); false = non-negative Gaussians. */
    signedResidual?: boolean;
    iterations?: [number, number, number];
    rng?: () => number;
    baseBlur?: number;
  },
): { mixture: GaborKernelMixture; model: Float32Array; mse: number; psnr: number };
export function sampleMaxwell(rng: () => number, a?: number): number;
export function erfApprox(x: number): number;
export function scaledComplexErf(x: number, y: number, out?: Float64Array): Float64Array;
export const GABOR_FIELD_GLSL: string;

// Next-Gen Physics Kernel: AVBD 6x6 Rigid/Joints, VBD+OGC Zero-Penetration Cloth/Rope, ST-FLIP 3D Fluid
export function solveSymmetric6x6(H: Float64Array, g: Float64Array, out: Float64Array): Float64Array;
export function solveSymmetric3x3(
  h00: number, h01: number, h02: number, h11: number, h12: number, h22: number,
  gx: number, gy: number, gz: number, out: Float64Array,
): Float64Array;

export class DynamicBvhBroadphase {
  nodeCount: number;
  root: number;
  constructor(initialCapacity?: number, fatMargin?: number);
  build(bodies: Array<Record<string, any>>): void;
  queryOverlappingPairs(bodies: Array<Record<string, any>>, outPairs: number[]): number[];
  queryAabb(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number, outIndices?: number[]): number[];
}

export class AvbdRigidWorld {
  bodies: Array<Record<string, any>>;
  joints: Array<Record<string, any>>;
  contacts: Array<Record<string, any>>;
  broadphase: DynamicBvhBroadphase;
  constructor(opts?: {
    gravity?: [number, number, number];
    groundY?: number;
    enableGround?: boolean;
    iterations?: number;
    postStabilizeIterations?: number;
    warmstartFactor?: number;
    stiffnessRamp?: number;
    minPenalty?: number;
    maxPenalty?: number;
    sleepLinearVel?: number;
    sleepAngularVel?: number;
  });
  addBody(opts?: Record<string, any>): Record<string, any>;
  addJoint(opts: {
    bodyA: any;
    bodyB?: any;
    anchorA?: [number, number, number];
    anchorB?: [number, number, number];
    restLength?: number;
    compliance?: number;
    maxForce?: number;
  }): Record<string, any>;
  applyImpulse(bodyOrId: any, ix: number, iy: number, iz: number, worldPoint?: [number, number, number] | null): void;
  step(dt: number): void;
  syncMeshes(): void;
  diagnostics(): {
    bodyCount: number;
    jointCount: number;
    contactCount: number;
    maxJointError: number;
    maxPenetration: number;
    totalKineticEnergy: number;
    hasNaN: boolean;
  };
}

export class VbdOgcCloth {
  readonly vertexCount: number;
  readonly edgeCount: number;
  readonly pos: Float64Array;
  readonly vel: Float64Array;
  geometry: THREE.BufferGeometry | null;
  wind: number[];
  colliders: Array<Record<string, any>>;
  constructor(opts: Record<string, any> & { acceleration?: VbdOgcClothAccelerationOptions | true | null });
  /** Chebyshev + periodic Anderson accelerator (null = plain VBD); OGC feasibility is re-enforced after every iterate. */
  accelerator: VbdAccelerator | null;
  setAcceleration(opts: VbdOgcClothAccelerationOptions | true | null | false): this;
  /** Incremental potential of the current substep (inertia + springs + active tethers; OGC barrier/friction excluded). */
  variationalEnergy(pos?: Float64Array, h?: number): number;
  setPin(index: number, worldPos?: [number, number, number] | null): void;
  movePin(index: number, x: number, y: number, z: number): void;
  addSphereCollider(opts?: { id?: string | null; center?: [number, number, number]; radius?: number }): Record<string, any>;
  addCapsuleCollider(opts?: { id?: string | null; a?: [number, number, number]; b?: [number, number, number]; radius?: number }): Record<string, any>;
  updateCollider(colliderOrId: any, aOrCenter: [number, number, number], b?: [number, number, number] | null): void;
  step(dt: number): void;
  syncGeometry(geo?: THREE.BufferGeometry | null): void;
  measurePenetration(): {
    vertexCount: number;
    penetratingVertices: number;
    maxCorePenetration: number;
    minSurfaceClearance: number;
    hasNaN: boolean;
  };
}
/** Cloth defaults: mode "paa", window 2, period 6, rho 0.9, energy safeguard on. */
export interface VbdOgcClothAccelerationOptions {
  mode?: VbdAccelerationMode;
  rho?: number;
  period?: number;
  window?: number;
  mixing?: boolean;
  safeguard?: boolean;
}

export function createCapeMeshCloth(opts?: Record<string, any>): {
  cloth: VbdOgcCloth;
  geometry: THREE.BufferGeometry;
  cols: number;
  rows: number;
};

export function createRopeChainCloth(opts?: Record<string, any>): VbdOgcCloth;

// Classical Computational Geometry, GJK+EPA, 3D Voronoi Fracture, Ragdoll, Raw WebGL2 SSFR, 3DGS & SG GI
export class ConvexPolyhedron3D {
  readonly vertices: Float64Array;
  readonly vertexCount: number;
  readonly faces: Int32Array[];
  readonly faceNormals: Float64Array;
  readonly volume: number;
  readonly centroid: Float64Array;
  readonly unitInertiaDiag: Float64Array;
  readonly boundingRadius: number;
  readonly halfExtents: Float64Array;
  constructor(vertices: Float64Array | number[], faces: Array<number[] | Int32Array>);
  static fromBox(hx: number, hy: number, hz: number): ConvexPolyhedron3D;
  static fromCylinder(radiusTop: number, radiusBottom: number, height: number, segments?: number): ConvexPolyhedron3D;
  recenterToCentroid(): [number, number, number];
  localSupport(dx: number, dy: number, dz: number, out: Float64Array | number[]): number;
  toBufferGeometry(interiorFaceFlags?: Uint8Array | null): THREE.BufferGeometry;
}

export function worldSupportOfBody(body: any, dx: number, dy: number, dz: number, out: Float64Array | number[]): Float64Array | number[];
export function gjkIntersect3D(bodyA: any, bodyB: any, maxIterations?: number): { hit: boolean; simplex: any[] };
export function epaPenetration3D(gjkSimplex: any[], bodyA: any, bodyB: any, maxIterations?: number): {
  nx: number; ny: number; nz: number; penetration: number;
  pax: number; pay: number; paz: number; pbx: number; pby: number; pbz: number;
} | null;
export function collideConvexGjkEpa(bodyA: any, bodyB: any, pushContact: (...args: any[]) => void): boolean;
export function clipConvexPolyhedronByPlane(
  poly: ConvexPolyhedron3D,
  nx: number, ny: number, nz: number, planeD: number,
  prevInteriorFlags?: Uint8Array | null,
): { poly: ConvexPolyhedron3D; faceIsInterior: Uint8Array } | null;
export function shatterConvexVoronoi3D(
  sourcePoly: ConvexPolyhedron3D | [number, number, number],
  opts?: Record<string, any>,
): Array<{
  convexHull: ConvexPolyhedron3D;
  faceIsInterior: Uint8Array;
  localCenter: [number, number, number];
  volume: number;
  mass: number;
  geometry: THREE.BufferGeometry;
}>;

export class AvbdRagdollBridge {
  readonly world: AvbdRigidWorld;
  readonly parts: Record<string, any>;
  readonly joints: Record<string, any>;
  readonly meshes: THREE.Mesh[];
  constructor(world: AvbdRigidWorld, opts?: Record<string, any>);
  setMotorStrength(stiffness: number): void;
  applyCombatHit(partName?: string, impulse?: [number, number, number], opts?: { goLimp?: boolean }): void;
  bindSkeletonBones(boneMap: Record<string, THREE.Object3D>): void;
  syncSkeleton(): void;
  dispose(): void;
}

export class ScreenSpaceFluidRenderer {
  readonly supported: boolean;
  particleRadius: number;
  filterRadius: number;
  sigmaDepth: number;
  constructor(renderer: THREE.WebGLRenderer, opts?: Record<string, any>);
  /** Renders a `FlipFluid` (time-synchronised ST-FLIP positions + foam) or a plain `{ count, px, py, pz, foam? }`. */
  render(
    fluid: FlipFluid | { count?: number; particleCount?: number; px: ArrayLike<number>; py: ArrayLike<number>; pz: ArrayLike<number>; foam?: ArrayLike<number> },
    camera: THREE.Camera,
    opts?: { captureRefraction?: boolean },
  ): boolean;
  dispose(): void;
}

export function computeCov3DFromScaleQuat(
  sx: number, sy: number, sz: number,
  qx: number, qy: number, qz: number, qw: number,
  out6: Float64Array | Float32Array, offset?: number,
): Float64Array | Float32Array;
export function radixSortSplatsBackToFront(
  centers4: Float32Array, count: number, viewMatrixElements: ArrayLike<number>,
  keysU16: Uint16Array, tempIdx: Int32Array, outOrderFloats: Float32Array, hist256: Int32Array,
): Float32Array;
export function parseSplatBinaryBuffer(arrayBuffer: ArrayBuffer): {
  count: number; centersOpacity: Float32Array; scales: Float32Array; quats: Float32Array; colors: Float32Array;
};

export class GaussianSplatRenderer {
  readonly supported: boolean;
  count: number;
  constructor(renderer: THREE.WebGLRenderer, opts?: { maxSplats?: number; additive?: boolean });
  setSplat(index: number, opts: {
    pos: [number, number, number];
    scale: [number, number, number];
    quat?: [number, number, number, number];
    color?: [number, number, number];
    opacity?: number;
    emissiveBoost?: number;
  }): void;
  loadParsedSplats(parsed: ReturnType<typeof parseSplatBinaryBuffer>): void;
  uploadSplats(positionsOnly?: boolean): void;
  render(camera: THREE.Camera): boolean;
  dispose(): void;
}

export interface SphericalGaussianLobe {
  axis: [number, number, number];
  sharpness: number;
  amplitude: [number, number, number];
}
export function evalSphericalGaussian(lobe: SphericalGaussianLobe, vx: number, vy: number, vz: number): [number, number, number];
export function sgProduct(g1: SphericalGaussianLobe, g2: SphericalGaussianLobe): SphericalGaussianLobe;
export function sgInnerProduct(g1: SphericalGaussianLobe, g2: SphericalGaussianLobe): [number, number, number];
export function sgIrradianceFitted(lobe: SphericalGaussianLobe, nx: number, ny: number, nz: number): [number, number, number];
export function evalAnisotropicSG(asg: Record<string, any>, vx: number, vy: number, vz: number): [number, number, number];
export function sgSpecularGgx(
  lobe: SphericalGaussianLobe,
  nx: number, ny: number, nz: number,
  vx: number, vy: number, vz: number,
  roughness: number, f0?: number,
): [number, number, number];
export function fitSphericalGaussianProbe(
  sampleEnv: (dx: number, dy: number, dz: number) => [number, number, number],
  opts?: { lobeCount?: number; sharpness?: number; sampleCount?: number },
): SphericalGaussianLobe[];
export const SG_GI_GLSL: string;
export function patchParametricRgbvLightmap(material: THREE.Material, opts: Record<string, any>): Record<string, any>;

export class FireXCombustion2D {
  readonly supported: boolean;
  readonly width: number;
  readonly height: number;
  readonly texture: THREE.Texture;
  readonly displayTarget: THREE.WebGLRenderTarget;
  constructor(renderer: THREE.WebGLRenderer, opts?: Record<string, any>);
  addFuelJet(jet: Record<string, any>): Record<string, any>;
  addWaterNozzle(nozzle: Record<string, any>): Record<string, any>;
  clearNozzles(): void;
  step(dt?: number): this;
  readDiagnostics(): {
    peakTempK: number;
    meanTempK: number;
    totalFuel: number;
    totalWater: number;
    burningCells: number;
    hasNaN: boolean;
  };
  dispose(): void;
}

export class FreeSurfaceLbm2D {
  readonly supported: boolean;
  readonly width: number;
  readonly height: number;
  readonly texture: THREE.Texture;
  readonly displayTarget: THREE.WebGLRenderTarget;
  constructor(renderer: THREE.WebGLRenderer, opts?: Record<string, any>);
  initDamBreak(opts?: { x0?: number; x1?: number; y0?: number; y1?: number; dropCenter?: [number, number] | null; dropRadius?: number }): void;
  step(substeps?: number): this;
  readDiagnostics(): {
    totalMass: number;
    liquidCells: number;
    interfaceCells: number;
    hasNaN: boolean;
  };
  dispose(): void;
}

export class MpmSandMud3D {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  particleCount: number;
  readonly px: Float64Array;
  readonly py: Float64Array;
  readonly pz: Float64Array;
  readonly saturation: Float64Array;
  constructor(opts?: Record<string, any>);
  spawnSandColumn(opts?: Record<string, any>): number;
  spawnBlock(boxMin: [number, number, number], boxMax: [number, number, number], opts?: Record<string, any>): number;
  sprayWater(center: [number, number, number], radius?: number, amount?: number): void;
  applyWheelExcavation(center: [number, number, number], wheelVel: [number, number, number], radius?: number): void;
  step(dt: number): void;
  syncInstancedMesh(instancedMesh: THREE.InstancedMesh, opts?: Record<string, any>): void;
  diagnostics(): {
    particleCount: number;
    spreadX: number;
    peakHeightY: number;
    meanSaturation: number;
    hasNaN: boolean;
  };
}

export function haarWaveletForward2D(data: Float64Array, N: number, scratchRow?: Float64Array): void;
export function haarWaveletInverse2D(data: Float64Array, N: number, scratchRow?: Float64Array): void;
export class WaveletFluid2D {
  readonly size: number;
  readonly u: Float64Array;
  readonly v: Float64Array;
  readonly phi: Float64Array;
  readonly psi: Float64Array;
  readonly liquidFraction: Float64Array;
  constructor(opts?: { size?: number; fixedPointIters?: number; damping?: number });
  setObstacleCircle(cx: number, cy: number, r: number): void;
  spawnAirBubble(cx: number, cy: number, r: number, upwardKick?: number): void;
  maxDivergence(): number;
  project(iters?: number): { initialDivergence: number; residualDivergence: number };
  step(dt?: number): { initialDivergence: number; residualDivergence: number };
}

export function packLightmapAtlasUvs(meshes: THREE.Mesh[], opts?: { marginUv?: number }): number;
export class WebglLightmapBaker {
  readonly size: number;
  sampleCount: number;
  readonly bvh: GpuSceneBVH;
  constructor(renderer: THREE.WebGLRenderer, opts?: { size?: number });
  prepareScene(root: THREE.Object3D | THREE.Object3D[], opts?: { autoPackUv1?: boolean }): number;
  bakeSamples(opts?: Record<string, any>): number;
  readBakedGroups(opts?: { encodeRgbv?: boolean }): {
    size: number;
    sampleCount: number;
    sunGroup: Float32Array;
    skyGroup: Float32Array;
    localGroup: Float32Array;
    combinedHdr: Float32Array;
    lightMapTexture: THREE.DataTexture;
    rgbv: any;
  };
  applyToMeshes(meshes: THREE.Mesh[], bakedResult: any, intensity?: number): void;
  dispose(): void;
}

export class SvgfDenoiser {
  readonly supported: boolean;
  readonly outputTarget: THREE.WebGLRenderTarget;
  readonly texture: THREE.Texture;
  constructor(renderer: THREE.WebGLRenderer, opts?: Record<string, any>);
  resetHistory(): void;
  denoise(inputs: {
    noisyColorTex: THREE.Texture;
    normalRoughTex: THREE.Texture;
    depthTex: THREE.Texture;
    velocityTex?: THREE.Texture | null;
    camera?: THREE.Camera | null;
  }): THREE.Texture;
  readOutputRgba(): Float32Array | null;
  dispose(): void;
}

export function evalDivergenceFreeTriadKernel(
  rx: number, ry: number, rz: number,
  wx: number, wy: number, wz: number,
  sigma: number, outVel: Float64Array, outJac?: Float64Array | null,
): void;
export function advectGaussiansDivergenceFree(
  centers4: Float32Array, covA4: Float32Array, covB4: Float32Array, count: number,
  vortices: Array<{ center: [number, number, number]; weight: [number, number, number]; sigma?: number }>,
  dt: number,
): void;
export function rayGaussianAnalyticalIntegral(
  rox: number, roy: number, roz: number,
  rdx: number, rdy: number, rdz: number,
  mx: number, my: number, mz: number,
  invDiag: [number, number, number], invOff: [number, number, number],
  peakDensity: number,
): { tau: number; tPeak: number };
export class GaussianRayTracer {
  readonly supported: boolean;
  count: number;
  nodeCount: number;
  constructor(renderer: THREE.WebGLRenderer, opts?: { maxSplats?: number });
  setGaussian(index: number, opts: Record<string, any>): void;
  buildBvhAndUpload(): void;
  render(camera: THREE.Camera, opts?: Record<string, any>): boolean;
  dispose(): void;
}

export const SSS_KERNEL_PRESETS: Record<string, Float32Array>;
export class ScreenSpaceContactShadows {
  readonly supported: boolean;
  readonly outputTarget: THREE.WebGLRenderTarget;
  constructor(renderer: THREE.WebGLRenderer, opts?: Record<string, any>);
  render(sceneColorTex: THREE.Texture, sceneDepthTex: THREE.Texture, camera: THREE.Camera, opts?: Record<string, any>): THREE.Texture;
  dispose(): void;
}
export class SeparableSubsurfaceScattering {
  readonly supported: boolean;
  readonly outputTarget: THREE.WebGLRenderTarget;
  constructor(renderer: THREE.WebGLRenderer, opts?: Record<string, any>);
  setPreset(name: "skin" | "jade" | "wax" | "blood"): void;
  render(sceneColorTex: THREE.Texture, sceneDepthTex: THREE.Texture, camera: THREE.Camera, opts?: Record<string, any>): THREE.Texture;
  dispose(): void;
}

// ---- Techniques ported or adapted from Fable 5.2 works (attributions in THIRD_PARTY_NOTICES.md) ----

export const FLOW_UNREACHABLE: 4294967295;
export const FLOW_BLOCKED: 0;
export const FLOW_WALKABLE: 1;
export const FLOW_SLOW: 2;
export type FlowWalkCode = 0 | 1 | 2;

export interface FlowFieldNavSpec {
  minX: number;
  minZ: number;
  cellSize?: number;
  cols: number;
  rows: number;
  slowCost?: number;
  maxStep?: number;
  goalSnapRadius?: number;
}

export interface FlowWalkableOptions {
  heightAt?: ((x: number, z: number) => number) | null;
  maxSlope?: number;
  slopeProbe?: number;
  blocked?: ((x: number, z: number, y: number) => boolean) | null;
  waterDepth?: ((x: number, z: number) => number) | null;
  maxWaterDepth?: number;
  slowWaterDepth?: number;
}

export interface CollisionBoxProbeOptions {
  halfExtent?: number;
  stepClearance?: number;
  bodyHeight?: number;
}

export interface FlowFromHeightfieldOptions extends Partial<FlowFieldNavSpec>, FlowWalkableOptions {
  collision?: CollisionWorld;
  boxProbe?: CollisionBoxProbeOptions;
}

export interface FlowFromCollisionWorldOptions extends Partial<FlowFieldNavSpec> {
  probeTop?: number;
  probeDepth?: number;
  maxSlope?: number;
  blocked?: (x: number, z: number, y: number) => boolean;
  waterDepth?: (x: number, z: number) => number;
  maxWaterDepth?: number;
  slowWaterDepth?: number;
  boxProbe?: CollisionBoxProbeOptions;
}

export function collisionBoxBlocker(
  world: { bvh: { intersectsBox(box: THREE.Box3, boxToMesh: THREE.Matrix4): boolean } },
  opts?: CollisionBoxProbeOptions,
): (x: number, z: number, y: number) => boolean;

/** Grid flow-field navigation: 8-neighbour Dijkstra distance field (no corner cutting) with steepest-descent steering. */
export class FlowFieldNav {
  constructor(spec: FlowFieldNavSpec);
  static fromHeightfield(grid: HeightfieldGrid, opts?: FlowFromHeightfieldOptions): FlowFieldNav;
  static fromCollisionWorld(world: CollisionWorld, opts?: FlowFromCollisionWorldOptions): FlowFieldNav;
  readonly minX: number;
  readonly minZ: number;
  readonly cellSize: number;
  readonly cols: number;
  readonly rows: number;
  readonly cellCount: number;
  slowCost: number;
  maxStep: number;
  goalSnapRadius: number;
  walk: Uint8Array;
  height: Float32Array;
  dist: Uint32Array;
  version: number;
  readonly pending: boolean;
  buildWalkable(opts?: FlowWalkableOptions): this;
  setWalkableAt(x: number, z: number, code: FlowWalkCode): boolean;
  invalidate(): void;
  cellOf(x: number, z: number): number;
  beginUpdate(): void;
  addGoal(x: number, z: number, cost?: number): number;
  step(maxNodes?: number): boolean;
  update(goalX: number, goalZ: number): boolean;
  updateGoals(goals: ArrayLike<number>, count?: number): number;
  isWalkable(x: number, z: number): boolean;
  reachable(x: number, z: number): boolean;
  distanceAt(x: number, z: number): number;
  sample(x: number, z: number, out: { x: number; y: number; z: number }, smooth?: boolean): boolean;
}

export interface FpsVec3Like { x: number; y: number; z: number; }
export interface FpsXZLike { x: number; z: number; }
export interface FpsTargetLike { position: FpsVec3Like; radius?: number; alive?: boolean; }

export interface WeaponFeelOptions {
  hipSpread?: number; adsSpread?: number; hipBloomSpread?: number; adsBloomSpread?: number;
  bloomPerShot?: number; bloomMax?: number; bloomRecovery?: number;
  movePenalty?: number; moveThreshold?: number; airPenalty?: number; adsRate?: number;
  recoilPitch?: number; recoilClimb?: number; recoilYaw?: number; adsRecoilReduction?: number;
  kickBack?: number; kickRoll?: number; traumaPerShot?: number;
  recoilReturn?: number; kickBackReturn?: number; kickRollReturn?: number; traumaDecay?: number;
  fireInterval?: number;
}
export interface WeaponShot { x: number; y: number; spread: number; climb: number; }
export interface WeaponMotion { moveSpeed?: number; airborne?: boolean; ads?: boolean | number; }
/** First-person weapon feel: ADS-blended spread with shot bloom and move/air penalties, three-channel recoil, trauma. */
export class WeaponFeel {
  constructor(opts?: WeaponFeelOptions);
  opts: Required<WeaponFeelOptions>;
  shot: WeaponShot;
  bloom: number; ads: number; moveSpeed: number; airborne: boolean;
  pitchKick: number; yawKick: number; gunKickBack: number; gunKickRoll: number;
  trauma: number; cooldown: number; shots: number;
  reset(): void;
  spread(): number;
  canFire(): boolean;
  fire(rng: () => number, out?: WeaponShot): WeaponShot;
  addTrauma(v: number): void;
  update(dt: number, motion?: WeaponMotion | null): void;
}
export function spreadDirection<T extends FpsVec3Like>(forward: FpsVec3Like, right: FpsVec3Like, up: FpsVec3Like, shot: { x: number; y: number }, out: T): T;

export interface ViewModelRigOptions {
  hipFov?: number; adsFov?: number; sprintFov?: number; stepLength?: number;
  bobHeight?: number; bobSway?: number; bobMinSpeed?: number; bobFullSpeed?: number; bobRate?: number;
  sprintMinSpeed?: number; sprintRate?: number;
  shakePitch?: number; shakeYaw?: number; shakeRoll?: number;
  shakePitchHz?: number; shakeYawHz?: number; shakeRollHz?: number;
  hipOffset?: [number, number, number]; adsOffset?: [number, number, number]; hipYaw?: number;
  reloadTime?: number; seed?: number;
}
export interface ViewModelRigOutput {
  camPitch: number; camYaw: number; camRoll: number; eyeOffset: number; fov: number;
  gunX: number; gunY: number; gunZ: number; gunRX: number; gunRY: number; gunRZ: number;
  magY: number; magTilt: number; steps: number; reloadDone: boolean;
}
export interface ViewModelMotion { moveSpeed?: number; grounded?: boolean; sprint?: boolean; verticalSpeed?: number; }
/** Camera + viewmodel offsets: recoil, trauma² noise shake, step-locked bob, ADS/sprint FOV, segmented reload pose. */
export class ViewModelRig {
  constructor(opts?: ViewModelRigOptions);
  opts: Required<ViewModelRigOptions>;
  noise: Float32Array;
  out: ViewModelRigOutput;
  time: number; stepPhase: number; bobAmp: number; sprint: number;
  reloadLeft: number; reloadDuration: number;
  readonly reloading: boolean;
  reset(): void;
  startReload(duration?: number): boolean;
  sampleNoise(channel: 0 | 1 | 2, x: number): number;
  update(dt: number, feel: WeaponFeel | null, motion?: ViewModelMotion | null, out?: ViewModelRigOutput): ViewModelRigOutput;
}

export interface AimAssistOptions {
  coneAngle?: number; slowdown?: number; maxPullRate?: number; settleAngle?: number; minRange?: number; maxRange?: number;
}
export interface AimAssistView { position: FpsVec3Like; forward: FpsVec3Like; right: FpsVec3Like; up: FpsVec3Like; }
export interface AimAssistOutput { lookScale: number; turnRight: number; turnUp: number; target: number; angle: number; }
/** In-cone look slowdown plus rate-capped pull toward the best target; never snaps. */
export class AimAssist {
  constructor(opts?: AimAssistOptions);
  opts: Required<AimAssistOptions>;
  out: AimAssistOutput;
  update(dt: number, view: AimAssistView, targets: ArrayLike<FpsTargetLike>, engaged?: boolean, out?: AimAssistOutput): AimAssistOutput;
}

export interface AttackMagnetOptions {
  range?: number; maxAngle?: number; distanceWeight?: number; angleWeight?: number;
  reach?: number; slideSpeed?: number; maxSlide?: number;
}
export interface AttackMagnetPick { index: number; distance: number; angle: number; score: number; }
export interface AttackMagnetStep { dx: number; dz: number; yaw: number; moved: number; gap: number; active: boolean; }
/** Melee target magnetism: distance/angle-weighted pick and a slide clamped so the attacker stops exactly at reach. */
export class AttackMagnet {
  constructor(opts?: AttackMagnetOptions);
  opts: Required<AttackMagnetOptions>;
  pick: AttackMagnetPick;
  out: AttackMagnetStep;
  target: FpsTargetLike | null;
  slideLeft: number;
  select(origin: FpsXZLike, forward: FpsXZLike, targets: ArrayLike<FpsTargetLike>, out?: AttackMagnetPick): AttackMagnetPick;
  begin(origin: FpsXZLike, forward: FpsXZLike, targets: ArrayLike<FpsTargetLike>, maxSlide?: number): number;
  end(): void;
  step(dt: number, origin: FpsXZLike, out?: AttackMagnetStep): AttackMagnetStep;
}

export interface Vec3Like { x: number; y: number; z: number; }
export interface TwoBoneIKSolveOptions { softness?: number; poleIsDirection?: boolean; }
/** Analytic two-bone IK (law of cosines + pole plane); writes mid/end joints, returns the reached distance. Zero-alloc. */
export function solveTwoBoneIK(root: Vec3Like, target: Vec3Like, pole: Vec3Like, lenUpper: number, lenLower: number, outMid: Vec3Like, outEnd: Vec3Like, opts?: TwoBoneIKSolveOptions): number;
export type TwoBoneIKEndMode = "none" | "keep" | "level" | "target";
export interface TwoBoneIKOptions {
  weight?: number; pole?: THREE.Vector3 | null; poleIsDirection?: boolean; softness?: number; preserveTwist?: boolean;
  endMode?: TwoBoneIKEndMode; endWeight?: number; endQuaternion?: THREE.Quaternion; groundNormal?: THREE.Vector3 | null; reference?: THREE.Object3D | null;
}
/** Two-bone IK on a THREE bone chain; run after `Animator.update()`, writes local quaternions only. */
export class TwoBoneIK {
  constructor(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, opts?: TwoBoneIKOptions);
  upper: THREE.Object3D; lower: THREE.Object3D; end: THREE.Object3D;
  weight: number; pole: THREE.Vector3 | null; poleIsDirection: boolean; softness: number; preserveTwist: boolean;
  endMode: TwoBoneIKEndMode; endWeight: number; endQuaternion: THREE.Quaternion; groundNormal: THREE.Vector3 | null; reference: THREE.Object3D | null;
  readonly mid: THREE.Vector3; readonly tip: THREE.Vector3; reach: number; reached: boolean;
  captureRest(): this;
  solve(target: THREE.Vector3): boolean;
}
export interface FootPlanterFoot { x: number; z: number; ankleHeight?: number; }
export interface FootRaycastHit { y: number; nx: number; ny: number; nz: number; }
export interface FootPlanterOptions {
  feet: FootPlanterFoot[]; stepThreshold?: number; forceThreshold?: number; snapDistance?: number; maxStepping?: number;
  stepDuration?: number; stepHeight?: number; predictTime?: number;
  heightAt?: ((x: number, z: number) => number) | null;
  raycast?: ((x: number, y: number, z: number, out: FootRaycastHit) => boolean) | null;
  probeHeight?: number; normalSpan?: number;
  onFootDown?: ((foot: number, x: number, y: number, z: number, stepLength: number) => void) | null;
  onFootUp?: ((foot: number, x: number, y: number, z: number) => void) | null;
}
/** Keeps planted feet pinned in the world and steps them to velocity-predicted targets when they drift too far. */
export class FootPlanter {
  constructor(opts: FootPlanterOptions);
  readonly count: number; readonly home: Float64Array; readonly ankleHeight: Float64Array;
  readonly pos: Float64Array; readonly from: Float64Array; readonly to: Float64Array; readonly normal: Float64Array; readonly progress: Float64Array;
  stepThreshold: number; forceThreshold: number; snapDistance: number; maxStepping: number; stepDuration: number; stepHeight: number; predictTime: number;
  heightAt: ((x: number, z: number) => number) | null;
  raycast: ((x: number, y: number, z: number, out: FootRaycastHit) => boolean) | null;
  probeHeight: number; normalSpan: number;
  onFootDown: ((foot: number, x: number, y: number, z: number, stepLength: number) => void) | null;
  onFootUp: ((foot: number, x: number, y: number, z: number) => void) | null;
  stepping: number; initialized: boolean;
  reset(bx: number, by: number, bz: number, yaw: number): this;
  update(dt: number, bx: number, by: number, bz: number, yaw: number, vx?: number, vz?: number): this;
  isSwinging(i: number): boolean;
  footPosition<T extends Vec3Like>(i: number, out: T): T;
  landingTarget<T extends Vec3Like>(i: number, out: T): T;
  footNormal<T extends Vec3Like>(i: number, out: T): T;
}
export interface LegIKRigLeg { upper: THREE.Object3D; lower: THREE.Object3D; end: THREE.Object3D; home?: { x: number; z: number }; ankleHeight?: number; pole?: THREE.Vector3 | null; }
export interface LegIKRigOptions extends Omit<FootPlanterOptions, "feet"> {
  body?: THREE.Object3D | null; legs: LegIKRigLeg[]; endMode?: TwoBoneIKEndMode; softness?: number; preserveTwist?: boolean;
}
/** FootPlanter + one TwoBoneIK per leg; usable as an Actor plugin (`attach(actor)`), call `update(dt)` after the Animator. */
export class LegIKRig {
  constructor(opts: LegIKRigOptions);
  body: THREE.Object3D | null; legs: LegIKRigLeg[]; enabled: boolean;
  iks: TwoBoneIK[] | null; planter: FootPlanter | null;
  attach(actor: { ch?: { root?: THREE.Object3D } }): this;
  reset(): this;
  update(dt: number): this;
}

export type GaitPresetName = "biped" | "quadruped" | "hexapod" | "octopod";
export interface GaitPresetTable { readonly names?: readonly string[]; readonly sides?: ArrayLike<number>; readonly phases: ArrayLike<number>; readonly duty?: number; readonly bobsPerCycle?: number; }
export const GAIT_PRESETS: Readonly<Record<GaitPresetName, GaitPresetTable & { readonly names: readonly string[]; readonly sides: readonly number[]; readonly phases: readonly number[]; readonly duty: number; readonly bobsPerCycle: number }>>;
export interface GaitParams {
  legCount: number; phases: Float64Array; sides: Int8Array;
  cycle: number; duty: number; stride: number; lift: number; footPitch: number;
  bobsPerCycle: number; bob: number; bobLag: number; sink: number; sinkDecay: number; sinkFreq: number;
  surge: number; sway: number; roll: number; pitch: number; yaw: number; shake: number; impactDecay: number;
}
export interface GaitSample {
  legCount: number; offset: Float64Array; lift: Float64Array; swing: Float64Array; plantAge: Float64Array; footPitch: Float64Array;
  speed: number; travel: number; bodyX: number; bodyY: number; bodyZ: number; roll: number; pitch: number; yaw: number;
  impact: number; shakeX: number; shakeY: number; shakeZ: number;
}
export function createGait(preset?: GaitPresetName | GaitPresetTable, overrides?: Partial<Omit<GaitParams, "legCount" | "phases" | "sides">>): GaitParams;
export function createGaitSample(legCount: number): GaitSample;
/** Stateless multi-leg gait: a pure function of `t` (use `sampleGaitPhase` with an integrated phase when cadence varies). */
export function sampleGait(t: number, params: GaitParams, out: GaitSample): GaitSample;
export function sampleGaitPhase(phase: number, params: GaitParams, out: GaitSample): GaitSample;
export function nextFootfall(t: number, params: GaitParams, leg: number): number;
export function lastFootfall(t: number, params: GaitParams, leg: number): number;
export function nextLiftOff(t: number, params: GaitParams, leg: number): number;
/** Calls `fn` for every footfall in (t0, t1] — frame-rate independent, no duplicates or misses. */
export function forEachFootfall(t0: number, t1: number, params: GaitParams, fn: (leg: number, time: number) => void): number;
export function naturalCycleTime(speed: number, legLength: number): number;
export function gaitCycleTime(speed: number, legLength: number, duty: number, maxStanceRatio?: number): number;
export function fitGaitToSpeed(params: GaitParams, speed: number, legLength: number, maxStanceRatio?: number): GaitParams;
export function swingEase(s: number): number;
export function swingLift(s: number): number;

export interface WfcTileDef { id: string; sockets: [string, string, string, string]; weight?: number; rotations?: boolean | number[]; }
/** Tiles with n/e/s/w edge sockets (north = −z), weights and optional rotation variants. */
export class WfcTileset {
  constructor(options: { sockets: string[]; tiles: WfcTileDef[]; fillerSocket?: string; fallbackTile?: string });
  readonly sockets: readonly string[];
  readonly socketCount: number;
  readonly fillerSocket: number;
  readonly tileIds: readonly string[];
  readonly tileCount: number;
  readonly variantCount: number;
  readonly variantTile: Int16Array;
  readonly variantRot: Uint8Array;
  readonly variantSockets: Uint8Array;
  readonly variantWeight: Float64Array;
  readonly wordCount: number;
  readonly sideMask: Int32Array;
  readonly fillerVariant: number;
  readonly terminators: Int16Array;
  socketIndex(name: string): number;
  tileIndex(id: string): number;
  variantSocket(variant: number, dir: number): number;
  variantTileId(variant: number): string;
  compatible(a: number, dir: number, b: number): boolean;
  canTerminate(socket: number): boolean;
}
export function createDemoWfcTileset(): WfcTileset;
export interface WfcChannelDef {
  socket: string; mode: "parity" | "tree" | "random";
  spacing?: number; warp?: number; warpPeriod?: number; tilt?: number; extra?: number; density?: number;
}
export const DEMO_WFC_CHANNELS: ReadonlyArray<Readonly<WfcChannelDef>>;
export interface WfcChunkResult { cx: number; cz: number; size: number; cells: Int16Array; ok: boolean; fallback: boolean; attempts: number; backtracks: number; }
export interface WfcChunkGenStats { chunks: number; attempts: number; backtracks: number; fallbackChunks: number; failedChunks: number; }
/** Chunked wave function collapse: each chunk depends only on (seed, cx, cz); hashed border sockets keep seams consistent. */
export class WfcChunkGen {
  constructor(options: { tileset: WfcTileset; chunkSize?: number; seed?: number; channels?: ReadonlyArray<WfcChannelDef>; fallback?: boolean; maxAttempts?: number; maxBacktracks?: number });
  readonly tileset: WfcTileset;
  readonly chunkSize: number;
  readonly seed: number;
  readonly fallback: boolean;
  maxAttempts: number;
  maxBacktracks: number;
  readonly stats: WfcChunkGenStats;
  createResult(): WfcChunkResult;
  generate(cx: number, cz: number, out?: WfcChunkResult): WfcChunkResult;
  borderSockets(cx: number, cz: number, out?: Int16Array): Int16Array;
}
export type ChunkRevealCallback = (cx: number, cz: number, handle: number) => void;
export interface ChunkRevealSchedulerOptions {
  cellSize?: number; revealRadius?: number; nearRadius?: number; forwardBias?: number; behindLimit?: number;
  hysteresis?: number; rippleDelay?: number; rippleJitter?: number; exitStagger?: number;
  enterDuration?: number; exitDuration?: number; minToggleInterval?: number; maxStartsPerUpdate?: number;
  capacity?: number; seed?: number;
  onRequest?: ChunkRevealCallback | null; onCancel?: ChunkRevealCallback | null; onEnter?: ChunkRevealCallback | null;
  onExit?: ChunkRevealCallback | null; onRelease?: ChunkRevealCallback | null;
}
/** Forward-biased reveal radius with distance ripple delays and hysteresis; ids feed `ChunkStreamer` commits. */
export class ChunkRevealScheduler {
  constructor(options?: ChunkRevealSchedulerOptions);
  static readonly PENDING: number;
  static readonly ENTERING: number;
  static readonly SHOWN: number;
  static readonly EXITING: number;
  static keyOf(cx: number, cz: number): number;
  cellSize: number; revealRadius: number; nearRadius: number; forwardBias: number; behindLimit: number;
  hysteresis: number; rippleDelay: number; rippleJitter: number; exitStagger: number;
  enterDuration: number; exitDuration: number; minToggleInterval: number; maxStartsPerUpdate: number; seed: number;
  onRequest: ChunkRevealCallback | null; onCancel: ChunkRevealCallback | null; onEnter: ChunkRevealCallback | null;
  onExit: ChunkRevealCallback | null; onRelease: ChunkRevealCallback | null;
  readonly capacity: number;
  clock: number;
  readonly activeCount: number;
  activeAt(i: number): number;
  cellX(handle: number): number;
  cellZ(handle: number): number;
  state(handle: number): number;
  progress(handle: number): number;
  enterTime(handle: number): number;
  exitTime(handle: number): number;
  find(cx: number, cz: number): number;
  progressAt(cx: number, cz: number): number;
  reset(): void;
  update(dt: number, focusX: number, focusZ: number, headingX?: number, headingZ?: number, instant?: boolean): void;
}
/** Snapped floating-origin rebasing for large worlds (render space stays near the origin). */
export class FloatingOrigin {
  constructor(options?: { threshold?: number; snap?: number });
  threshold: number; snap: number;
  originX: number; originZ: number; shiftX: number; shiftZ: number; rebases: number;
  update(focusWorldX: number, focusWorldZ: number): boolean;
  toLocal<T extends { x: number; z: number }>(x: number, z: number, out: T): T;
  toWorld<T extends { x: number; z: number }>(x: number, z: number, out: T): T;
  shiftObject<T extends { position: { x: number; z: number } } | { x: number; z: number }>(obj: T): T;
}

export type SpineAxis = "x" | "y" | "z";
export interface SpineDeformOptions { axis?: SpineAxis; offset?: number; }
export interface SpineVec3Like { x: number; y: number; z: number; }
/** Equal-arc-length spine points with rotation-minimizing frames in preallocated Float32Arrays. */
export class SpineCurve {
  constructor(opts?: { count?: number; spacing?: number; up?: SpineVec3Like | null; frameMode?: "up" | "transport" });
  readonly count: number;
  readonly spacing: number;
  readonly length: number;
  up: THREE.Vector3;
  frameMode: "up" | "transport";
  readonly positions: Float32Array;
  readonly tangents: Float32Array;
  readonly normals: Float32Array;
  readonly binormals: Float32Array;
  setFromPolyline(points: ArrayLike<number>, pointCount?: number): this;
  computeFrames(): this;
  sample(s: number, outPosition: THREE.Vector3 | null, outTangent?: THREE.Vector3 | null, outNormal?: THREE.Vector3 | null, outBinormal?: THREE.Vector3 | null): THREE.Vector3 | null;
}
/** Fixed-spacing head trail (ring buffer) resampled into a `SpineCurve`; zero-alloc per frame. */
export class SpineTrail {
  constructor(opts?: { spacing?: number; count?: number; segment?: number; capacity?: number; up?: SpineVec3Like | null; frameMode?: "up" | "transport" });
  readonly spacing: number;
  readonly spine: SpineCurve;
  readonly capacity: number;
  readonly points: Float64Array;
  readonly size: number;
  readonly newest: number;
  readonly remainder: number;
  readonly head: THREE.Vector3;
  readonly length: number;
  reset(position: SpineVec3Like, forward?: SpineVec3Like | null): this;
  advance(position: SpineVec3Like): this;
  update(position: SpineVec3Like): SpineCurve;
  resample(): SpineCurve;
  point(k: number, out: THREE.Vector3): THREE.Vector3;
  pointAt(s: number, out: THREE.Vector3): THREE.Vector3;
}
/** N×3 RGBA32F texture (position / tangent / normal rows) shared by every spine-deformed material. */
export class SpineTexture {
  constructor(count: number);
  readonly count: number;
  readonly data: Float32Array;
  readonly texture: THREE.DataTexture;
  readonly uniforms: { uSpineTex: THREE.IUniform<THREE.DataTexture>; uSpineInfo: THREE.IUniform<THREE.Vector4> };
  update(spine: SpineCurve): this;
  dispose(): void;
}
/** Bends a straight mesh modelled along `axis` onto the spine in the vertex shader (normals and tangents follow). */
export function patchSpineDeformMaterial<M extends THREE.Material>(material: M, spine: SpineTexture, opts?: SpineDeformOptions): M;
export function setSpineDeformOffset(material: THREE.Material, offset: number): boolean;
export function createSpineShadowMaterials(spine: SpineTexture, opts?: SpineDeformOptions): { depth: THREE.MeshDepthMaterial; distance: THREE.MeshDistanceMaterial };
export function applySpineDeform<T extends THREE.Mesh>(mesh: T, spine: SpineTexture, opts?: SpineDeformOptions): T;
/** CPU mirror of the spine deform shader for picking and collision. */
export function deformPointCpu(spine: SpineCurve, local: SpineVec3Like, out: THREE.Vector3, opts?: SpineDeformOptions, normal?: SpineVec3Like | null, outNormal?: THREE.Vector3 | null): THREE.Vector3;

export type CinematicAnchor = ((t: number, out: THREE.Vector3) => THREE.Vector3) | THREE.Vector3 | number[];
export type CinematicEase = "linear" | "smooth" | "smoother" | "in" | "out" | ((u: number) => number);
export type CameraRig = (s: ShotSample, out: CameraPose) => void;
export type LocalFrameFn = (t: number, out: THREE.Matrix4) => THREE.Matrix4;
export type GradeFn = (s: ShotSample, out: CinematicGrade) => void;
export type LightsFn = (s: ShotSample, out: CinematicLights) => void;
export type ImpactKind = "negative" | "duotone" | "ink" | "flash";
export type CinematicColorSpec = THREE.ColorRepresentation | [number, number, number];
export type CinematicVec2Spec = THREE.Vector2 | [number, number];
export type CinematicVec3Spec = THREE.Vector3 | [number, number, number];
export type CinematicGradeNumberField = "exposure" | "shake" | "kick" | "aberration" | "ringStrength" | "ringRadius" | "ringWidth" | "split" | "speed" | "speedMode" | "seed" | "negative" | "duotone" | "ink" | "inkThreshold" | "inkBurst" | "flash" | "fade";
export type CinematicGradeColorField = "shadowTint" | "highlightTint" | "speedColor" | "negativeDark" | "negativeLight" | "duotoneDark" | "duotoneLight" | "inkColor" | "paperColor" | "flashColor" | "fadeColor";
export type CinematicGradeVec2Field = "ringCenter" | "speedCenter" | "speedDirection" | "impactCenter";
export type CinematicGradeSpec = Partial<Record<CinematicGradeNumberField, number> & Record<CinematicGradeColorField, CinematicColorSpec> & Record<CinematicGradeVec2Field, CinematicVec2Spec>>;
export interface CinematicDirectionalLightSpec { direction?: CinematicVec3Spec; color?: CinematicColorSpec; intensity?: number }
export interface CinematicLightsSpec {
  key?: CinematicDirectionalLightSpec; rim?: CinematicDirectionalLightSpec; fill?: CinematicDirectionalLightSpec;
  energy?: { position?: CinematicVec3Spec; color?: CinematicColorSpec; intensity?: number; distance?: number };
  exposure?: number;
}
export interface CameraPoseSpec { position?: CinematicVec3Spec | { x: number; y: number; z: number }; target?: CinematicVec3Spec | { x: number; y: number; z: number }; fov?: number; roll?: number }

export function toCinematicAnchor(spec: CinematicAnchor): (t: number, out: THREE.Vector3) => THREE.Vector3;
export function pulseEnvelope(t: number, t0: number, attack?: number, decay?: number): number;

/** Fritsch–Carlson monotone cubic track: never overshoots monotone keys. `keys` rows are [t, v0, v1, ...]. */
export class MonotoneTrack {
  constructor(keys: number[][]);
  readonly length: number;
  readonly channels: number;
  readonly times: Float64Array;
  readonly values: Float64Array;
  readonly tangents: Float64Array;
  sample(t: number, channel?: number): number;
  sampleVec3(t: number, out: THREE.Vector3, channel?: number): THREE.Vector3;
}

export interface BakedSpringOptions { dims?: number; tStart?: number; tEnd: number; rate?: number; frequency?: number; damping?: number; initial?: number[] | null; initialVelocity?: number[] | null }
/** Spring follower baked into a table at build time and read back as a pure function of t. */
export class BakedSpring {
  constructor(target: (t: number, out: Float64Array) => void, opts: BakedSpringOptions);
  readonly dims: number;
  readonly tStart: number;
  readonly rate: number;
  readonly count: number;
  readonly data: Float32Array;
  sample(t: number, channel?: number): number;
  sampleVec3(t: number, out: THREE.Vector3, channel?: number): THREE.Vector3;
}
export function bakeSpring(target: (t: number) => number, opts: { tStart?: number; tEnd: number; rate?: number; frequency?: number; damping?: number; initial?: number; initialVelocity?: number }): BakedSpring;
export function springAnchor(anchor: CinematicAnchor, opts: { tStart?: number; tEnd: number; rate?: number; frequency?: number; damping?: number }): ((t: number, out: THREE.Vector3) => THREE.Vector3) & { spring: BakedSpring };

export class CameraPose {
  position: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  roll: number;
  copy(p: CameraPose): this;
  lerpPoses(a: CameraPose, b: CameraPose, w: number): this;
  fromCamera(camera: THREE.Camera & { fov?: number }, lookDistance?: number): this;
  applyTo<T extends THREE.PerspectiveCamera>(camera: T): T;
  isFinite(): boolean;
}

export class CinematicGrade {
  exposure: number; shake: number; kick: number; aberration: number;
  ringStrength: number; ringRadius: number; ringWidth: number; split: number;
  speed: number; speedMode: number; seed: number;
  negative: number; duotone: number; ink: number; inkThreshold: number; inkBurst: number; flash: number; fade: number;
  shadowTint: THREE.Color; highlightTint: THREE.Color; speedColor: THREE.Color;
  negativeDark: THREE.Color; negativeLight: THREE.Color; duotoneDark: THREE.Color; duotoneLight: THREE.Color;
  inkColor: THREE.Color; paperColor: THREE.Color; flashColor: THREE.Color; fadeColor: THREE.Color;
  ringCenter: THREE.Vector2; speedCenter: THREE.Vector2; speedDirection: THREE.Vector2; impactCenter: THREE.Vector2;
  reset(): this;
  copy(g: CinematicGrade): this;
  lerpGrades(a: CinematicGrade, b: CinematicGrade, w: number): this;
}

export interface CinematicDirectionalLight { direction: THREE.Vector3; color: THREE.Color; intensity: number }
export class CinematicLights {
  key: CinematicDirectionalLight;
  rim: CinematicDirectionalLight;
  fill: CinematicDirectionalLight;
  energy: { position: THREE.Vector3; color: THREE.Color; intensity: number; distance: number };
  exposure: number;
  reset(): this;
  copy(o: CinematicLights): this;
  lerpLights(a: CinematicLights, b: CinematicLights, w: number): this;
}
export function applyCinematicLights(
  lights: CinematicLights,
  rig: { key?: THREE.DirectionalLight; rim?: THREE.DirectionalLight; fill?: THREE.DirectionalLight; energy?: THREE.PointLight },
  opts?: { focus?: THREE.Vector3 | null; distance?: number },
): void;

export class ShotSample { t: number; lt: number; dur: number; u: number; frame: number; index: number; id: string }

export function cameraDolly(opts: { from: CinematicAnchor; to?: CinematicAnchor; look?: CinematicAnchor; lookTo?: CinematicAnchor; fov?: number; fovTo?: number; roll?: number; rollTo?: number; ease?: CinematicEase }): CameraRig;
export function cameraOrbit(opts?: { center?: CinematicAnchor; radius?: number; radiusTo?: number; height?: number; heightTo?: number; yaw?: number; yawTo?: number; lookHeight?: number; fov?: number; fovTo?: number; ease?: CinematicEase }): CameraRig;
export function cameraFollow(opts: { anchor: CinematicAnchor; offset?: number[]; lookOffset?: number[]; look?: CinematicAnchor | null; heading?: ((t: number) => number) | null; fov?: number }): CameraRig;
export function cameraRide(opts: { frame: LocalFrameFn; from: number[]; to?: number[]; look: number[]; lookTo?: number[]; fov?: number; fovTo?: number; ease?: CinematicEase }): CameraRig;
export function cameraCloseUp(opts: { frame: LocalFrameFn; offset?: number[]; offsetTo?: number[]; look?: number[]; fov?: number; fovTo?: number; minDistance?: number; ease?: CinematicEase }): CameraRig;
export function cameraCrane(opts: { keys: number[][]; look?: CinematicAnchor; lookKeys?: number[][] | null; fov?: number; clock?: "shot" | "film" }): CameraRig & { track: MonotoneTrack };
export function cameraWeightedLook(rig: CameraRig, opts: { anchors: CinematicAnchor[]; weights: number[][]; smoothing?: number; taps?: number; aim?: number[][] | null; clock?: "shot" | "film" }): CameraRig;

export class CutsceneFrame {
  t: number; frame: number; shotIndex: number; shotId: string; lt: number; blend: number;
  pose: CameraPose; grade: CinematicGrade; lights: CinematicLights;
}

export interface CutsceneShotSpec {
  id?: string; start?: number; end?: number; duration?: number;
  camera: CameraRig;
  grade?: CinematicGradeSpec | GradeFn | null;
  lights?: CinematicLightsSpec | LightsFn | null;
  blendIn?: number; blendEase?: CinematicEase; fallback?: CameraPoseSpec | null; data?: unknown;
}
export interface CutsceneCue { id: string; t: number; [key: string]: unknown }
export interface CutsceneImpactSpec { t: number; kind?: ImpactKind; frames?: number | [number, number]; amount?: number; center?: [number, number] }
export interface CutscenePulseSpec { t: number; field: CinematicGradeNumberField; amount?: number; attack?: number; decay?: number }
export interface CutsceneRingSpec { t: number; center?: [number, number]; speed?: number; duration?: number; strength?: number; width?: number }
export interface CutsceneShot {
  readonly id: string; readonly index: number; readonly start: number; readonly end: number; readonly dur: number;
  readonly camera: CameraRig; readonly blendIn: number; readonly fallback: CameraPose; readonly data: unknown;
}
export interface CutsceneDirectorOptions {
  shots: CutsceneShotSpec[];
  cues?: Array<{ id?: string; t: number; [key: string]: unknown }> | Record<string, number> | null;
  impacts?: CutsceneImpactSpec[];
  pulses?: CutscenePulseSpec[];
  rings?: CutsceneRingSpec[];
  fps?: number;
  fallback?: CameraPoseSpec | null;
  shake?: { position?: number; angle?: number; frequency?: number; seed?: number };
  enterBlend?: number;
  exitBlend?: number;
  autoExit?: boolean;
  lookDistance?: number;
  timeScale?: TimeScaleStack | null;
  timeScaleChannel?: string | null;
  onCue?: ((cue: CutsceneCue, direction: 1 | -1, director: CutsceneDirector) => void) | null;
  onEnd?: ((director: CutsceneDirector) => void) | null;
}
/**
 * Shot-list cutscene sequencer: `evaluate(t)` is a pure function of film time (scrub/seek/reverse safe), cues fire
 * once per crossing, blended shot cuts, and blended hand-off to and from the gameplay camera.
 */
export class CutsceneDirector {
  constructor(opts: CutsceneDirectorOptions);
  readonly fps: number;
  readonly duration: number;
  readonly shots: ReadonlyArray<CutsceneShot>;
  readonly cues: ReadonlyArray<CutsceneCue>;
  readonly errors: string[];
  time: number;
  speed: number;
  state: "idle" | "playing" | "exiting";
  handoff: number;
  enterBlend: number;
  exitBlend: number;
  autoExit: boolean;
  lookDistance: number;
  shakePosition: number;
  shakeAngle: number;
  shakeFrequency: number;
  timeScale: TimeScaleStack | null;
  timeScaleChannel: string | null;
  onCue: ((cue: CutsceneCue, direction: 1 | -1, director: CutsceneDirector) => void) | null;
  onEnd: ((director: CutsceneDirector) => void) | null;
  readonly frame: CutsceneFrame;
  registerDirection(mod?: { cameras?: Record<string, CameraRig> | null; grades?: Record<string, CinematicGradeSpec | GradeFn> | null; lights?: Record<string, CinematicLightsSpec | LightsFn> | null }): this;
  shotIndexAt(t: number): number;
  cueTime(id: string): number | undefined;
  createFrame(): CutsceneFrame;
  evaluate(t: number, out?: CutsceneFrame): CutsceneFrame;
  begin(opts?: { at?: number; camera?: THREE.PerspectiveCamera | null; enterBlend?: number; exitBlend?: number }): this;
  update(rawDt: number, globalScale?: number): CutsceneFrame;
  seek(t: number, opts?: { fireCues?: boolean }): CutsceneFrame;
  seekFrame(n: number, opts?: { fireCues?: boolean }): CutsceneFrame;
  stepFrames(n: number, opts?: { fireCues?: boolean }): CutsceneFrame;
  jumpShot(delta: number, opts?: { fireCues?: boolean }): CutsceneFrame;
  end(exitBlend?: number): this;
  apply(camera: THREE.PerspectiveCamera): boolean;
}

export const CINEMATIC_GRADE_SHADER: {
  uniforms: Record<string, THREE.IUniform>;
  vertexShader: string;
  fragmentShader: string;
};
/** Full-screen cinematic grade: kick, aberration, shockwave refraction, split toning, speed lines, impact frames, flash. */
export class CinematicGradePass extends Pass {
  constructor(opts?: { width?: number; height?: number });
  uniforms: Record<string, THREE.IUniform>;
  material: THREE.ShaderMaterial;
  grade: CinematicGrade;
  clock: number;
  redrawRate: number;
  setGrade(grade: CinematicGrade): this;
  hit(opts?: { strength?: number; center?: CinematicVec2Spec | null; ring?: boolean; flash?: number; impact?: ImpactKind | null; impactSeconds?: number }): this;
  impact(kind: ImpactKind, seconds?: number, amount?: number, center?: CinematicVec2Spec | null): this;
  hitstop(seconds: number, kind?: ImpactKind, amount?: number): this;
  flash(amount?: number, decay?: number): this;
  shockwave(center?: CinematicVec2Spec | null, opts?: { speed?: number; duration?: number; strength?: number; width?: number }): this;
  clearEvents(): this;
  update(dt?: number): this;
  setSize(width: number, height: number): void;
  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void;
  dispose(): void;
}

/** View-space normal (rgb) + linear view depth (a, 0 = background) prepass shared by stylize passes; `needsSwap = false`. */
export class NormalDepthPass extends Pass {
  constructor(scene: THREE.Scene, camera: THREE.Camera, options?: { faceNormals?: boolean; type?: THREE.TextureDataType });
  scene: THREE.Scene;
  camera: THREE.Camera;
  readonly material: THREE.ShaderMaterial;
  readonly target: THREE.WebGLRenderTarget;
  readonly texture: THREE.Texture;
  setCamera(camera: THREE.Camera): void;
  render(renderer: THREE.WebGLRenderer): void;
}
/** Replaces NaN / ±Inf texels with the mean of finite neighbours (put it before bloom); finite texels pass bit-exact. */
export class NanGuardPass extends Pass {
  constructor();
  readonly material: THREE.ShaderMaterial;
}
export interface TiltShiftPassOptions {
  scene?: THREE.Scene | null; camera?: THREE.Camera | null; prepass?: NormalDepthPass | null;
  focus?: number; focusRange?: number; blurRange?: number;
  nearFocusRange?: number; nearBlurRange?: number; nearScale?: number; nearThreshold?: number;
  maxRadius?: number; levels?: number; pixelScale?: number;
}
/** Miniature look: depth- (or screen-band-) driven CoC blur, optional Bayer8 posterize and crisp low-res upsample. */
export class TiltShiftPass extends Pass {
  constructor(options?: TiltShiftPassOptions);
  readonly mode: "depth" | "screen";
  readonly prepass: NormalDepthPass | null;
  focus: number; focusRange: number; blurRange: number;
  nearFocusRange: number; nearBlurRange: number; nearScale: number; nearThreshold: number;
  maxRadius: number; levels: number; pixelScale: number;
  readonly ditherOffset: THREE.Vector2;
  readonly subpixel: THREE.Vector2;
  readonly gatherMaterial: THREE.ShaderMaterial;
  readonly upsampleMaterial: THREE.ShaderMaterial;
  setCamera(camera: THREE.Camera): void;
}
export interface InkOutlinePassOptions {
  scene?: THREE.Scene | null; camera?: THREE.Camera | null; prepass?: NormalDepthPass | null; faceNormals?: boolean;
  color?: THREE.ColorRepresentation; opacity?: number; thickness?: number; depthThreshold?: number;
  foldLow?: number; foldHigh?: number; wobble?: number; wobbleScale?: number; pressure?: number;
  hatch?: number; hatchLight?: number; hatchDark?: number; hatchSpacing?: number; hatchWidth?: number;
}
/** Ink outlines from 1/z depth second derivatives and normal folds, world-anchored wobble, LOD'd pencil hatching. */
export class InkOutlinePass extends Pass {
  constructor(options?: InkOutlinePassOptions);
  readonly prepass: NormalDepthPass;
  camera: THREE.Camera;
  readonly color: THREE.Color;
  opacity: number; thickness: number; depthThreshold: number; foldLow: number; foldHigh: number;
  wobble: number; wobbleScale: number; pressure: number;
  hatch: number; hatchLight: number; hatchDark: number; hatchSpacing: number; hatchWidth: number;
  readonly material: THREE.ShaderMaterial;
  setCamera(camera: THREE.Camera): void;
}
/** Anisotropic Kuwahara painterly filter (structure tensor + 8-sector polynomial weights, Kyprianidis et al.). */
export class KuwaharaPass extends Pass {
  constructor(options?: { radius?: number; sharpness?: number; tensorSigma?: number; alpha?: number; varianceScale?: number });
  radius: number; sharpness: number; tensorSigma: number; alpha: number; varianceScale: number;
}
export const PIXEL_ART_MAX_PALETTE: number;
export const DEFAULT_PIXEL_PALETTE: readonly number[];
/** Block-averaged pixel art: 4×4 Bayer dither and nearest palette colour in OKLab; output is exactly palette colours. */
export class PixelArtPass extends Pass {
  constructor(options?: { pixelSize?: number; palette?: THREE.ColorRepresentation[]; dither?: number; colorSpace?: "srgb" | "linear" });
  pixelSize: number;
  dither: number;
  colorSpace: "srgb" | "linear";
  readonly offset: THREE.Vector2;
  readonly palette: THREE.Color[];
  setPalette(colors: THREE.ColorRepresentation[]): void;
}
