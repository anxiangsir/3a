// Re-export from published `3a/qa` package so internal 3a tests stay single-sourced.
export {
  createDeterministicRng,
  withSeededMathRandom,
  quantizeSnapshot,
  digestSnapshots,
  ReplayHarness,
  auditThreeHotPathAllocations,
} from "../../packages/qa/ReplayHarness.js";
