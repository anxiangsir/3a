// Classic browser entry point exposing unified CoachEngine & CoachCanvas2D on globalThis.ThreeA.Coach.
import {
  CoachEngine,
  gradeTiming,
  defaultGlyph,
  DEFAULT_GLYPHS,
  DEFAULT_COACH_COLORS,
  COACH_TIMING,
} from "./CoachEngine.js";
import { CoachCanvas2D } from "./CoachCanvas2D.js";
import { CoachPlanner, scanTimingWindow, searchMoveAnswer, createFsmRuntimeProbe } from "./CoachPlanner.js";

const root = typeof window !== "undefined" ? window : globalThis;
root.ThreeA = root.ThreeA || {};
root.ThreeA.Coach = {
  CoachEngine,
  CoachCanvas2D,
  CoachPlanner,
  scanTimingWindow,
  searchMoveAnswer,
  createFsmRuntimeProbe,
  gradeTiming,
  glyph: defaultGlyph,
  DEFAULT_GLYPHS,
  DEFAULT_COACH_COLORS,
  COACH_TIMING,
};
