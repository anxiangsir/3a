// Types for `3a/t1` (build/3a.t1.module.js): Mob-SS temporal super-resolution + frame interpolation, a port of
// github.com/Mob-FGSR/mob-ss (CC BY-NC 4.0 — non-commercial use only) of Yang et al., "Lightweight, Edge-Aware,
// and Temporally Consistent Supersampling for Mobile Real-Time Rendering", ACM TOG 44(6) 2025, DOI 10.1145/3763348.
import type * as THREE from "three";
import type { Pass } from "three/addons/postprocessing/Pass.js";
import type { VelocityBuffer } from "./action-3d";

export type SupersampleMode = "t1" | "taa" | "bilinear" | "isr";
export const SUPERSAMPLE_MODES: readonly SupersampleMode[];
/** Decodes the embedded 8-bit trained SR lookup table (13 classes x 4 sub-pixels x 4x4 filters). */
export function decodeT1Lut(): Float32Array;

export interface TemporalSupersamplerOptions {
  width?: number;
  height?: number;
  scale?: number;
  mode?: SupersampleMode;
  jitter?: boolean;
  taaJitter?: boolean;
  jitterPhases?: number;
  alpha?: number;
  /** TAA-upscale baseline history weight (default 1). */
  taaAlpha?: number;
  /** TAA-upscale baseline reconstruction-kernel scale, in input pixels (default 2). */
  taaKernelScale?: number;
  depthScale?: number;
  edgeThreshold?: number;
  depthReject?: number;
  dynamicBias?: number;
  linearInput?: boolean;
  interpolation?: boolean;
  shadowFlow?: boolean;
  velocity?: VelocityBuffer;
}

export class TemporalSupersampler {
  constructor(renderer: THREE.WebGLRenderer, opts?: TemporalSupersamplerOptions);
  mode: SupersampleMode;
  scale: number;
  interpolation: boolean;
  width: number;
  height: number;
  renderWidth: number;
  renderHeight: number;
  readonly texture: THREE.Texture;
  output: THREE.WebGLRenderTarget;
  colorTarget: THREE.WebGLRenderTarget;
  velocity: VelocityBuffer;
  interpolator: FrameInterpolator | null;
  jitterOffset: THREE.Vector2;
  frameIndex: number;
  setSize(width: number, height: number): void;
  reset(): void;
  setMode(mode: SupersampleMode): void;
  nextJitter(out?: THREE.Vector2): THREE.Vector2;
  render(scene: THREE.Scene, camera: THREE.Camera, target?: THREE.WebGLRenderTarget | null): THREE.Texture;
  upscale(
    color: THREE.Texture,
    velocity: THREE.Texture,
    target?: THREE.WebGLRenderTarget | null,
    jitterX?: number,
    jitterY?: number,
    shadow?: THREE.Texture | null,
  ): THREE.Texture;
  interpolate(target: THREE.WebGLRenderTarget | null, delta?: number): void;
  blit(texture: THREE.Texture, target: THREE.WebGLRenderTarget | null, opaque?: boolean): void;
  dispose(): void;
}

export class FrameInterpolator {
  constructor(
    renderer: THREE.WebGLRenderer,
    opts: {
      renderWidth: number;
      renderHeight: number;
      presentWidth?: number;
      presentHeight?: number;
      depthScale?: number;
      linearInput?: boolean;
      useFlow?: boolean;
      depthThreshold?: number;
      colorThreshold?: number;
    },
  );
  useFlow: boolean;
  frameCount: number;
  readonly motionTexture: THREE.Texture;
  readonly selectTexture: THREE.Texture;
  setSize(renderWidth: number, renderHeight: number, presentWidth?: number, presentHeight?: number): void;
  reset(): void;
  update(color: THREE.Texture, velocity: THREE.Texture, shadow?: THREE.Texture | null): void;
  interpolate(target: THREE.WebGLRenderTarget | null, delta?: number): void;
  dispose(): void;
}

/** EffectComposer scene pass; pass it to `new PostProcessStack(..., { scenePass })` from `3a/3d`. */
export class TemporalUpscalePass extends Pass {
  constructor(scene: THREE.Scene, camera: THREE.Camera, supersampler: TemporalSupersampler);
  scene: THREE.Scene;
  camera: THREE.Camera;
  supersampler: TemporalSupersampler;
  readonly presentsGenerated: boolean;
}
