export class EventBus {
  on<T = any>(event: string, fn: (payload: T) => void): () => void;
  once<T = any>(event: string, fn: (payload: T) => void): () => void;
  off<T = any>(event: string, fn: (payload: T) => void): void;
  emit<T = any>(event: string, payload?: T): void;
  clear(event?: string): void;
}

export interface TimeScaleEffectSpec {
  scale?: number;
  total?: number;
  blendIn?: number;
  blendOut?: number;
  keys?: [number, number][];
}

export class TimeScaleStack {
  base: number;
  channels: Map<string, number>;
  effects: Map<string, any>;
  providers: Map<string, (rawDt: number) => number>;
  setChannel(name: string, scale: number | null): void;
  channel(name: string): number;
  setProvider(id: string, fn: ((rawDt: number) => number) | null): void;
  playEffect(id: string, spec: TimeScaleEffectSpec): void;
  cancelEffect(id: string): void;
  evaluateGlobal(rawDt: number): number;
  reset(): void;
}

export interface InputOptions {
  pointerLock?: boolean;
  dragLook?: boolean;
  wheelZoom?: boolean;
  ignoreTyping?: boolean;
  preventKeys?: string[];
}

export class Input {
  dom: HTMLElement | null;
  keys: Set<string>;
  pressed: Set<string>;
  released: Set<string>;
  listeners: Set<(code: string, isDown: boolean) => void>;
  mouse: { dx: number; dy: number };
  wheelDelta: number;
  stick: { x: number; y: number };
  locked: boolean;
  dragging: boolean;
  enabled: boolean;
  resetId: number;
  constructor(dom?: HTMLElement | null, opts?: InputOptions);
  subscribe(fn: (code: string, isDown: boolean) => void): () => void;
  down(code: string): void;
  up(code: string): void;
  look(dx: number, dy: number): void;
  setStick(x: number, y: number): void;
  held(code: string): boolean;
  wasPressed(code: string): boolean;
  wasReleased(code: string): boolean;
  takeMouse(out?: { dx: number; dy: number } | null): { dx: number; dy: number };
  takeWheel(): number;
  lockPointer(): void;
  reset(): void;
  endFrame(): void;
  dispose(): void;
}

export class HoldTapTracker {
  code: string;
  holdThreshold: number;
  age: number | null;
  constructor(code?: string, opts?: { holdThreshold?: number });
  reset(): void;
  update(
    input: {
      resetId?: number;
      wasPressed?(code: string): boolean;
      wasReleased?(code: string): boolean;
      held?(code: string): boolean;
      pressed?(code: string): boolean;
      released?(code: string): boolean;
      down?(code: string): boolean;
    },
    rawDt: number,
    opts?: { captured?: boolean },
  ): { tapped: boolean; held: boolean; age: number | null };
}

export const DEFAULT_GAMEPAD_MAP: Record<number, string>;

/** One-shot rumble impulse: motor magnitudes in [0, 1], linear fade to zero over `duration` seconds. */
export interface RumbleSpec {
  strong: number;
  weak: number;
  duration: number;
}

export type RumblePresetName = "impact" | "hit" | "land" | "shot" | "explosion" | "kerb" | "gravel";

export const RUMBLE_PRESETS: Readonly<Record<RumblePresetName, Readonly<RumbleSpec>>>;

/** Structural subset of the W3C `Gamepad` that `GamepadBridge.poll` reads (real pads or test mocks). */
export interface GamepadLike {
  connected?: boolean;
  axes?: ArrayLike<number>;
  buttons?: ArrayLike<{ pressed?: boolean; value?: number } | number>;
  vibrationActuator?: {
    playEffect(type: string, params: { startDelay?: number; duration: number; strongMagnitude: number; weakMagnitude: number }): unknown;
    reset?(): unknown;
  } | null;
}

export class GamepadBridge {
  connected: boolean;
  activePadIndex: number;
  /** Global rumble multiplier; 0 disables haptics. */
  rumbleScale: number;
  /** Seconds between keep-alive `playEffect` calls while rumble is active. */
  rumbleRefresh: number;
  /** Motor magnitudes mixed by the last `poll` (after `rumbleScale`). */
  readonly rumbleStrong: number;
  readonly rumbleWeak: number;
  constructor(
    input: Input,
    opts?: { deadzone?: number; lookSensitivity?: number; buttonMap?: Record<number, string>; rumbleScale?: number; rumbleRefresh?: number },
  );
  poll(dt?: number, mockPads?: ArrayLike<GamepadLike | null> | null): boolean;
  releaseAll(): void;
  /** Queues a one-shot impulse; returns false for an unknown preset or non-positive duration. */
  rumble(kind: RumblePresetName | RumbleSpec, intensity?: number): boolean;
  /** Continuous channel (e.g. tire slip) that persists until changed; 0/0 silences it. */
  setRumbleChannel(name: string, strong: number, weak: number): void;
  clearRumble(): void;
}

export function detectTouchMode(): boolean;

export interface TouchOverlayOptions {
  rootSelector?: string;
  hudSelector?: string;
  sprintCode?: string;
  layout?: (overlay: TouchOverlay, safeRect: { left: number; top: number; right: number; bottom: number }, u: number) => void;
}

export class TouchOverlay {
  readonly portrait: boolean;
  u: number;
  constructor(input: Input, opts?: TouchOverlayOptions);
  releaseAll(): void;
  layout(): void;
  enterFullscreen(): Promise<void>;
  toggleFullscreen(): void;
}

export function installTouchKeys2D(opts?: Record<string, any>): any;

export function gunzipBytes(bytes: Uint8Array): Promise<Uint8Array>;
export function mapConcurrent<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]>;
export function fetchBytesWithRetry(
  url: string,
  onProgress?: ((got: number, total: number) => void) | null,
  retries?: number,
  retryBaseMs?: number,
  fetchOpts?: RequestInit,
): Promise<Uint8Array>;

export interface AssetManifestEntry {
  path: string;
  label?: string;
  type?: string;
  group?: string;
  flipY?: boolean;
  repeat?: boolean;
  srgb?: boolean;
  mipmaps?: boolean;
  [key: string]: any;
}

export interface AssetProgressInfo {
  label?: string;
  got?: number;
  total?: number;
  done?: number;
  count?: number;
  stage?: string;
}

export class AssetManager {
  baseUrl: string;
  files: Record<string, any>;
  constructor(opts?: {
    baseUrl?: string;
    decoders?: Record<string, (bytes: Uint8Array, entry: AssetManifestEntry, manager: AssetManager) => any>;
    onUrlModifier?: ((modifier: (url: string) => string) => void) | null;
    persistentCacheName?: string | null;
    concurrency?: number;
    retries?: number;
    retryBaseMs?: number;
  });
  enablePersistentCache(cacheName?: string): this;
  registerDecoder(type: string, fn: (bytes: Uint8Array, entry: AssetManifestEntry, manager: AssetManager) => any): this;
  resolveUrl(logicalPath: string): string;
  hasServerAssets(probePath: string): Promise<boolean>;
  useLocalFolder(fileList: FileList | File[], requiredPaths?: string[]): string[];
  fetchBytes(logicalPath: string, onProgress?: ((got: number, total: number) => void) | null): Promise<Uint8Array>;
  loadManifest<T extends Record<string, string | AssetManifestEntry>>(
    manifest: T,
    opts?: {
      group?: string;
      onProgress?: ((fraction: number, text: string, info: AssetProgressInfo) => void) | null;
      prepare?: (() => Promise<any>) | null;
      formatProgress?: ((info: AssetProgressInfo) => string) | null;
      concurrency?: number;
    },
  ): Promise<{ [K in keyof T]: any }>;
  releaseGroup(groupId: string, disposer?: ((value: any, key: string) => void) | null): void;
}

export class Catalog {
  addEntry(entry: Record<string, any>): this;
  addEntries(entries: Record<string, any>[]): this;
  ensureLoaded(id: string, ctx?: Record<string, any>): Promise<any>;
  getModuleForArena(arenaId: string): any;
}

/** JSON-serializable simulation snapshot returned by `state()`, `step()` and `reset()`; its fields are runtime-specific. */
export type DebugState = Record<string, unknown>;

/** Runtime hooks bound by `DebugBridge.attach`; every hook is optional and hooks merge across calls. */
export interface DebugRuntimeHooks {
  /** Booted and steppable. Defaults to true once any hook is attached. */
  isReady?(): boolean;
  state?(): DebugState;
  /** Advances exactly one fixed frame (simulation + render). */
  step?(dt: number): void;
  /** Presents the current state without advancing time. */
  render?(): void;
  setKey?(code: string, isDown: boolean): void;
  /** Releases every held input and drops pending edges. */
  clearInput?(): void;
  /** Restores the initial simulation state. */
  reset?(): void;
  /** Realtime loop control; `startLoop` must do nothing while `bridge.paused`. */
  startLoop?(): void;
  stopLoop?(): void;
  /** Optional JSON-serializable runtime/kinematics stats snapshot. */
  stats?(): Record<string, unknown>;
  /** Optional structured action dispatcher for scripted QA and visual diagnostics. */
  sendAction?(action: Record<string, unknown>): unknown;
  /** Optional project invariant checks executed automatically by `3a qa`. */
  runSelfTests?(): unknown;
}

/** `window.__3A_DEBUG__` once a runtime is attached; games add their own members through `extend`. */
export interface DebugRuntimeApi {
  readonly log: DebugBridge["log"];
  readonly ready: boolean;
  /** Page opened with `?qa=1`: the bridge holds the clock from boot. */
  readonly qa: boolean;
  /** True while the bridge holds the simulation clock (no realtime loop). */
  readonly paused: boolean;
  /** Active `Math.random` seed (`?seed=` or the last `reset(seed)`), or null when unseeded. */
  readonly seed: number | null;
  state(): DebugState;
  /** Pauses realtime, advances `frames` (1..36000) fixed steps of `dt` (0 < dt <= 1 s) and returns `state()`. */
  step(dt?: number, frames?: number): DebugState;
  setKey(code: string, isDown: boolean): void;
  /** Restores the initial state; a uint32 seed (or the active one) restarts `Math.random` first. */
  reset(seed?: number): DebugState;
  pause(): void;
  resume(): void;
  hasHook(name: keyof DebugRuntimeHooks): boolean;
  stats?(): Record<string, unknown>;
  sendAction?(action: Record<string, unknown>): unknown;
  runSelfTests?(): unknown;
  extend(nameOrMembers: string | object, value?: unknown): DebugBridge;
  [member: string]: unknown;
}

export class DebugBridge {
  log: Array<Record<string, any>>;
  api: Record<string, any>;
  readonly qa: boolean;
  paused: boolean;
  seed: number | null;
  readonly ready: boolean;
  /** `qa` and `seed` default to the page URL flags `?qa=1` and `?seed=<uint32>`. */
  constructor(opts?: { maxLog?: number; aliases?: string[]; qa?: boolean; seed?: number | null });
  setClock(fn: () => number): void;
  record(entry: Record<string, any>): void;
  extend(nameOrMembers: string | object, value?: unknown): this;
  attach(hooks: DebugRuntimeHooks): this;
  hasHook(name: keyof DebugRuntimeHooks): boolean;
  state(): DebugState;
  step(dt?: number, frames?: number): DebugState;
  setKey(code: string, isDown: boolean): void;
  reset(seed?: number): DebugState;
  pause(): void;
  resume(): void;
  stats(): Record<string, unknown>;
  sendAction(action: Record<string, unknown>): unknown;
  runSelfTests(): unknown;
  install(): this;
  uninstall(): this;
}

export interface MotionCommandSpec {
  id: string;
  name?: string;
  sequence: string[];
  maxFrames?: number;
}

export const DEFAULT_MOTION_COMMANDS: MotionCommandSpec[];

export class MotionCommandParser {
  capacity: number;
  commands: MotionCommandSpec[];
  constructor(opts?: { commands?: MotionCommandSpec[]; capacity?: number });
  reset(): void;
  push(token: string, frame: number): string | null;
  recent(limit?: number): Array<{ token: string; frame: number }>;
}

export interface MarkovPredictionResult {
  action: string | null;
  probability: number;
  confidence: number;
  entropy: number;
  matchedOrder: number;
  support: number;
  distribution: Record<string, number>;
}

export class MarkovCommandPredictor {
  order: number;
  windowSize: number;
  smoothing: number;
  backoff: boolean;
  totalObservations: number;
  constructor(opts?: {
    order?: number;
    windowSize?: number;
    smoothing?: number;
    actions?: string[];
    backoff?: boolean;
  });
  reset(phase?: string | null): void;
  observe(action: string, phase?: string): void;
  predict(phase?: string, recentSeq?: string[] | null): MarkovPredictionResult;
  topRules(phase?: string, limit?: number): Array<{
    order: number;
    context: string[];
    predicted: string;
    probability: number;
    support: number;
  }>;
}

export function computeTruncatedPathSignature(
  points: number[][],
  opts?: { depth?: number; includePoint?: boolean; normalizeScale?: boolean },
): number[];

export function buildSignatureFeatureStream(
  trajectory: number[][],
  opts?: { sigWindow?: number; depth?: number; pointWeight?: number; sig1Weight?: number; sig2Weight?: number },
): Float64Array[];

export function computeDtwDistance(
  seqA: ArrayLike<number>[],
  seqB: ArrayLike<number>[],
  opts?: { bandRatio?: number; normalizeByLength?: boolean },
): number;

export interface GoalRecognitionResult {
  topGoal: string | null;
  probability?: number;
  confidence: number;
  probabilities: Record<string, number>;
  distances: Record<string, number>;
  progress: Record<string, number>;
}

export class OnlinePathSignatureDtwRecognizer {
  constructor(opts?: {
    sigWindow?: number;
    depth?: number;
    maxStreamLength?: number;
    temperature?: number;
    pointWeight?: number;
    sig1Weight?: number;
    sig2Weight?: number;
    subsequenceMode?: boolean;
  });
  registerGoal(goalId: string, exemplars: number[][] | number[][][], opts?: { label?: string; prior?: number }): void;
  resetStream(): void;
  observe(point: ArrayLike<number>): GoalRecognitionResult;
}

export class ContextNGramTrie {
  maxN: number;
  decay: number;
  backoffAlpha: number;
  smoothing: number;
  actions: string[];
  constructor(opts?: {
    maxN?: number;
    decay?: number;
    backoffAlpha?: number;
    smoothing?: number;
    actions?: string[];
  });
  registerActions(actions: string[]): void;
  reset(): void;
  observe(action: string, contextKey?: string, historyOverride?: string[] | null): void;
  predict(contextKey?: string, history?: string[] | null): {
    action: string | null;
    probability: number;
    matchedDepth: number;
    contextHit: boolean;
    distribution: Record<string, number>;
  };
  sample(contextKey?: string, history?: string[] | null, rng?: () => number): string | null;
}

export const DEFAULT_FIGHTING_MOVES: Record<string, Record<string, any>>;
export function createFightingForwardModel(
  moves?: Record<string, Record<string, any>>,
  opts?: { stageHalfWidth?: number; decisionTicks?: number },
): Record<string, any>;

export class OpponentModelMcts {
  constructor(opts?: {
    forwardModel?: Record<string, any>;
    opponentModel?: { predict(ctx: string, history?: string[]): { distribution: Record<string, number> } } | null;
    iterations?: number;
    maxDepth?: number;
    ucbC?: number;
    opponentExploreEps?: number;
    discount?: number;
    rng?: () => number;
  });
  search(rootState: Record<string, any>): {
    action: string;
    expectedValue: number;
    ranking: Array<{ action: string; visits: number; meanValue: number }>;
    opponentPrediction: any;
    simulations: number;
  };
}

export class OpponentModelRhea {
  constructor(opts?: {
    forwardModel?: Record<string, any>;
    opponentModel?: { predict(ctx: string, history?: string[]): { distribution: Record<string, number> } } | null;
    horizon?: number;
    populationSize?: number;
    generations?: number;
    mutationRate?: number;
    evalSamples?: number;
    rng?: () => number;
  });
  search(rootState: Record<string, any>): {
    action: string;
    bestPlan: string[];
    fitness: number;
  };
}

// ---- Adaptive resolution and shader-compile monitoring (ported from MIT Fable 5.2 works; see THIRD_PARTY_NOTICES.md) ----

export interface ResolutionGovernorOptions {
  targetFps?: number; minScale?: number; maxScale?: number; initialScale?: number; step?: number;
  msaaLevels?: number[] | null; windowSeconds?: number; stallSeconds?: number; downMarginFps?: number;
  upHeadroom?: number; refreshMarginFps?: number; confirmWindows?: number; severeRatio?: number;
  cooldownSeconds?: number; retrySeconds?: number; maxRetrySeconds?: number; revertIneffective?: boolean;
  minGain?: number; ineffectiveSleepSeconds?: number; maxIneffectiveSleepSeconds?: number;
  onChange?: ((scale: number, msaa: number, governor: ResolutionGovernor) => void) | null;
}
export interface PixelRatioTarget { setPixelRatio(ratio: number): void; getPixelRatio?(): number }
/**
 * Renderer-agnostic dynamic-resolution governor: windowed fps (or GPU ms) with hysteresis, MSAA-then-scale ladder,
 * failed-ceiling memory with exponential retry backoff, and revert of drops that did not help.
 */
export class ResolutionGovernor {
  constructor(options?: ResolutionGovernorOptions);
  targetFps: number; readonly minScale: number; readonly maxScale: number; readonly step: number;
  revertIneffective: boolean;
  onChange: ((scale: number, msaa: number, governor: ResolutionGovernor) => void) | null;
  readonly levelScales: Float64Array; readonly levelMsaa: Int32Array; readonly levelCount: number;
  readonly level: number; readonly scale: number; readonly msaa: number;
  readonly time: number; readonly fps: number; readonly gpuMs: number; readonly bestFps: number;
  readonly changes: number; readonly ceilingLevel: number; readonly retryDelay: number;
  readonly ineffectiveSleep: number; readonly ineffectiveReverts: number;
  readonly ceilingSeconds: number; readonly downBlockedSeconds: number; readonly ceilingScale: number;
  setTargetFps(fps: number): this;
  reset(): this;
  update(dtSeconds: number, gpuMs?: number): boolean;
  attach(target: ((scale: number, msaa: number, governor: ResolutionGovernor) => void) | PixelRatioTarget,
    options?: { basePixelRatio?: number }): () => void;
}
export interface CompileEvent { kind: "shader" | "program"; label: string; seq: number; frame: number; at: number }
export interface CompileCheckpoint { total: number; frame: number }
export interface CompileFrameRecord { frames: number; compiles: number; compileFrames: number; maxCompilesPerFrame: number; labels: string[] }
export type WebGL2ContextSource = WebGL2RenderingContext | { getContext(): WebGL2RenderingContext };
/** Counts and labels shader compiles / program links on one WebGL2 context; asserts zero compiles during play. */
export class ShaderCompileMonitor {
  constructor(glOrRenderer?: WebGL2ContextSource | null, options?: { maxEvents?: number; labels?: boolean });
  maxEvents: number; captureLabels: boolean; gl: WebGL2RenderingContext | null;
  readonly shaders: number; readonly programs: number; readonly total: number; readonly attached: boolean;
  readonly labelCounts: Map<string, number>; readonly events: CompileEvent[];
  readonly frame: number; readonly framesSinceLastCompile: number; readonly compilesThisFrame: number;
  attach(glOrRenderer: WebGL2ContextSource): boolean;
  detach(): void;
  reset(): this;
  on(listener: (event: CompileEvent) => void): () => void;
  markFrame(): number;
  startRecording(): this;
  stopRecording(): CompileFrameRecord;
  checkpoint(): CompileCheckpoint;
  compilesSince(checkpoint: CompileCheckpoint): number;
  eventsSince(checkpoint: CompileCheckpoint): CompileEvent[];
  assertNoCompilesSince(checkpoint: CompileCheckpoint, context?: string): void;
}
/** Non-blocking EXT_disjoint_timer_query_webgl2 ring; every method is a no-op when the extension is missing. */
export class GpuTimerQuery {
  constructor(glOrRenderer: WebGL2ContextSource | null, options?: { poolSize?: number; smoothing?: number });
  readonly supported: boolean; smoothing: number;
  readonly lastMs: number; readonly smoothedMs: number; readonly samples: number; readonly discarded: number;
  begin(): boolean;
  end(): void;
  poll(): number;
  dispose(): void;
}

// ---- Procedural audio synthesis (ported from MIT Fable 5.2 works; see THIRD_PARTY_NOTICES.md) ----

export type NoiseKind = "white" | "pink" | "brown";
export interface RenderNoiseLoopOptions { kind?: NoiseKind; seconds?: number; sampleRate?: number; seed?: number; crossfade?: number; rms?: number; out?: Float32Array | null; }
/** Seeded seamless noise loop (equal-power crossfade back into the start). */
export function renderNoiseLoop(options?: RenderNoiseLoopOptions): Float32Array;

export interface ModalPartial { ratio: number; amp?: number; t60?: number; beatHz?: number; }
export interface RenderModalOptions { partials: ReadonlyArray<ModalPartial>; fundamental?: number; seconds?: number; sampleRate?: number; attack?: number; twinMix?: number; gain?: number; out?: Float32Array | null; }
/** Modal synthesis: damped-sine partials (two-pole recursion) with optional detuned twins for beating; accumulates into `out`. */
export function renderModal(options: RenderModalOptions): Float32Array;
export const MODAL_PRESETS: Readonly<{
  bell: ReadonlyArray<Readonly<{ ratio: number; amp: number; t60: number; beatHz: number }>>;
  bar: ReadonlyArray<Readonly<{ ratio: number; amp: number; t60: number }>>;
}>;

export interface KarplusStrongOptions { freq?: number; seconds?: number; sampleRate?: number; t60?: number; brightness?: number; pluckPosition?: number; seed?: number; gain?: number; out?: Float32Array | null; }
export function renderKarplusStrong(options?: KarplusStrongOptions): Float32Array;

export interface SynthReverbIR { sampleRate: number; channels: Float32Array[]; }
export interface ReverbIROptions { sampleRate?: number; rt60?: number; preDelay?: number; seconds?: number; seed?: number; damping?: number; channels?: number; attack?: number; }
/** Decorrelated exponentially decaying noise IR with RT60, pre-delay and frequency-dependent damping. */
export function generateReverbIR(options?: ReverbIROptions): SynthReverbIR;

/** ITU-R BS.1770-4 integrated loudness (K-weighting, 400 ms blocks, −70 LUFS / −10 LU gates). */
export function measureLufs(channels: Float32Array | ReadonlyArray<ArrayLike<number>>, sampleRate?: number, options?: { channelWeights?: ReadonlyArray<number> | null }): number;
export interface NormalizeLufsOptions { ceilingDb?: number | null; lookahead?: number; release?: number; maxIterations?: number; tolerance?: number; channelWeights?: ReadonlyArray<number> | null; }
export interface NormalizeLufsResult { gain: number; inputLufs: number; outputLufs: number; limited: boolean; }
export function normalizeLufs(channels: Float32Array | ReadonlyArray<Float32Array>, sampleRate?: number, targetLufs?: number, options?: NormalizeLufsOptions): NormalizeLufsResult;

export const SVF_MODE: Readonly<{ LOWPASS: 0; BANDPASS: 1; HIGHPASS: 2; NOTCH: 3 }>;
export type SvfMode = 0 | 1 | 2 | 3;
export type WritableNumberArray = { [index: number]: number; length: number };
/** Zero-delay-feedback (TPT) state-variable filter; zero allocation per sample. */
export class SvfFilter {
  constructor(sampleRate?: number, cutoff?: number, q?: number);
  readonly sampleRate: number;
  readonly cutoff: number;
  readonly q: number;
  readonly k: number;
  readonly lp: number;
  readonly bp: number;
  readonly hp: number;
  setCutoff(cutoff: number, q?: number): this;
  reset(): this;
  process(x: number): number;
  processBlock<T extends WritableNumberArray>(input: T, output?: undefined, mode?: SvfMode, start?: number, end?: number): T;
  processBlock<T extends WritableNumberArray>(input: ArrayLike<number>, output: T, mode?: SvfMode, start?: number, end?: number): T;
}

export interface SynthScheduledEvent<T = unknown> { readonly time: number; readonly duration: number; data: T | null; readonly seq: number; }
export type SynthEventCallback<T = unknown> = (event: SynthScheduledEvent<T>, fromTime: number, offset: number, joined: boolean) => void;
/** Look-ahead window scheduler: each event fires once regardless of window slicing; seek joins sounding events mid-way. */
export class EventScheduler<T = unknown> {
  constructor(options?: { lookahead?: number; joinThreshold?: number });
  lookahead: number;
  joinThreshold: number;
  readonly events: SynthScheduledEvent<T>[];
  readonly cursorTime: number;
  add(time: number, duration?: number, data?: T | null): SynthScheduledEvent<T>;
  remove(event: SynthScheduledEvent<T>): boolean;
  clear(): void;
  seek(time: number): void;
  schedule(t0: number, t1: number, onEvent: SynthEventCallback<T>, offset?: number): number;
  advance(now: number, onEvent: SynthEventCallback<T>, offset?: number): number;
}
export type SynthEnvelopeCurve = "linear" | "exp" | "hold";
export type SynthEnvelopePoints = ReadonlyArray<readonly [number, number] | readonly [number, number, SynthEnvelopeCurve]>;
export function sampleEnvelope(points: SynthEnvelopePoints, t: number): number;
export function scheduleEnvelope(param: AudioParam, points: SynthEnvelopePoints, fromTime?: number, offset?: number): void;

export function createConvolverFromIR(ctx: BaseAudioContext, ir: SynthReverbIR, options?: { normalize?: boolean }): ConvolverNode;
export interface SynthVoiceSpec {
  kind?: "tone" | "noise"; type?: OscillatorType; periodicWave?: PeriodicWave; freq?: number; freqTo?: number; detune?: number;
  glide?: number; attack?: number; hold?: number; decay?: number; gain?: number; filter?: BiquadFilterType; cutoff?: number;
  cutoffTo?: number; q?: number; pan?: number; noise?: AudioBuffer; seed?: number; destination?: AudioNode;
}
export interface SynthVoiceHandle { source: AudioScheduledSourceNode; output: GainNode; endTime: number; }
/** One-shot tone or seeded-noise voice with glide, filter sweep, envelope and pan; disconnects itself when done. */
export function playSynthVoice(ctx: BaseAudioContext, spec: SynthVoiceSpec, when?: number): SynthVoiceHandle;

export const SYNTH_ENGINE_PROCESSOR_NAME: "3a-synth-engine";
export type SynthEngineParamName = "rpm" | "load" | "throttle" | "cylinders" | "airspeed";
export const SYNTH_ENGINE_PARAMETERS: ReadonlyArray<Readonly<{ name: SynthEngineParamName; defaultValue: number; minValue: number; maxValue: number; automationRate: "k-rate" }>>;
export interface SynthEngineOptions {
  rpm?: number; load?: number; throttle?: number; cylinders?: number; airspeed?: number; blades?: number;
  cylinderImbalance?: number; jitter?: number; smoothing?: number; gain?: number; exhaustTuning?: number; gustiness?: number; seed?: number;
}
/** Per-sample engine/propeller/wind synthesis (firing pulses through exhaust resonances); the same code runs in the worklet. */
export class SynthEngineDsp {
  constructor(sampleRate?: number, options?: SynthEngineOptions, FilterClass?: typeof SvfFilter);
  readonly sampleRate: number;
  readonly targets: Float64Array;
  rpm: number; load: number; throttle: number; cylinders: number; airspeed: number;
  blades: number; cylinderImbalance: number; jitter: number; smoothing: number; gain: number; exhaustTuning: number; gustiness: number; seed: number;
  setParams(p: SynthEngineOptions): this;
  reset(): this;
  process(left: Float32Array, right?: Float32Array | null, start?: number, end?: number): void;
}
export const SYNTH_WORKLET_SOURCE: string;
export interface RegisterSynthWorkletOptions {
  processorOptions?: SynthEngineOptions;
  parameterData?: Partial<Record<SynthEngineParamName, number>>;
  outputChannelCount?: number;
  AudioWorkletNodeClass?: typeof AudioWorkletNode;
}
/** Loads the engine processor (Blob URL, once per context) and returns an AudioWorkletNode with k-rate params. */
export function registerSynthWorklet(ctx: BaseAudioContext, options?: RegisterSynthWorkletOptions): Promise<AudioWorkletNode>;
