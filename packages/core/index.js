// Core platform primitives shared across 3D and 2D runtimes.
export { EventBus } from "./EventBus.js";
export { TimeScaleStack } from "./TimeScaleStack.js";
export { Input } from "./Input.js";
export { HoldTapTracker } from "./HoldTapTracker.js";
export { GamepadBridge, DEFAULT_GAMEPAD_MAP, RUMBLE_PRESETS } from "./GamepadBridge.js";
export { TouchOverlay, detectTouchMode } from "./TouchOverlay.js";
export { installTouchKeys2D } from "./TouchKeys2D.js";
export { AssetManager, gunzipBytes, mapConcurrent, fetchBytesWithRetry } from "./AssetManager.js";
export { Catalog } from "./Catalog.js";
export { DebugBridge } from "./DebugBridge.js";
// Adaptive resolution and shader-compile monitoring (ported from MIT Fable 5.2 works; see THIRD_PARTY_NOTICES.md).
export { ResolutionGovernor } from "./ResolutionGovernor.js";
export { ShaderCompileMonitor, GpuTimerQuery } from "./ShaderCompileMonitor.js";
// Procedural audio synthesis (ported from MIT Fable 5.2 works; see THIRD_PARTY_NOTICES.md).
export {
  renderNoiseLoop,
  renderModal,
  MODAL_PRESETS,
  renderKarplusStrong,
  generateReverbIR,
  measureLufs,
  normalizeLufs,
  SvfFilter,
  SVF_MODE,
  EventScheduler,
  sampleEnvelope,
  scheduleEnvelope,
  createConvolverFromIR,
  playSynthVoice,
} from "./SynthAudio.js";
export {
  SynthEngineDsp,
  SYNTH_WORKLET_SOURCE,
  SYNTH_ENGINE_PROCESSOR_NAME,
  SYNTH_ENGINE_PARAMETERS,
  registerSynthWorklet,
} from "./SynthWorklet.js";
export {
  DEFAULT_MOTION_COMMANDS,
  MotionCommandParser,
  MarkovCommandPredictor,
  computeTruncatedPathSignature,
  buildSignatureFeatureStream,
  computeDtwDistance,
  OnlinePathSignatureDtwRecognizer,
  ContextNGramTrie,
  DEFAULT_FIGHTING_MOVES,
  createFightingForwardModel,
  OpponentModelMcts,
  OpponentModelRhea,
} from "./PlayerCommandAlgorithms.js";
