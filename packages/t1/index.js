// 3a/t1 — Mob-SS temporal super-resolution + frame interpolation (Yang et al., ACM TOG 2025, DOI 10.1145/3763348).
// Separate bundle because the ported official code (github.com/Mob-FGSR/mob-ss) and its trained LUT are licensed
// CC BY-NC 4.0 (non-commercial); `3a/3d` stays free of it. `VelocityBuffer` (motion vectors) lives in `3a/3d`.
export { TemporalSupersampler, TemporalUpscalePass, FrameInterpolator, SUPERSAMPLE_MODES, decodeT1Lut } from "./TemporalSupersampler.js";
