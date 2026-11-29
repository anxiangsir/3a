// Unified coaching & timing-lane primitives shared across 3D (DOM overlay) and 2D (Canvas lane) runtimes.
export { CoachEngine, gradeTiming, defaultGlyph, DEFAULT_GLYPHS, DEFAULT_COACH_COLORS, COACH_TIMING } from "./CoachEngine.js";
export { CoachOverlay } from "./CoachOverlay.js";
export { CoachCanvas2D } from "./CoachCanvas2D.js";
export { CoachPlanner, scanTimingWindow, searchMoveAnswer, createFsmRuntimeProbe } from "./CoachPlanner.js";
export {
  buildClipRealTimeMap,
  clipSpanToRealSeconds,
  extractMontageThreats,
  createMontageCoachScript,
} from "./MontageCoachBuilder.js";
