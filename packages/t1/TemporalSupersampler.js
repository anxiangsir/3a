// Temporal super-resolution + frame interpolation for WebGL2 (TODO T1). Port of the official Mob-SS code
// (https://github.com/Mob-FGSR/mob-ss, CC BY-NC 4.0 — attribution kept; non-commercial terms apply to the
// ported algorithm, the trained LUT and the frame-generation shaders) of
//   Sipeng Yang, Jiayu Ji, Junhao Zhuge, Jinzhe Zhao, Qiang Qiu, Chen Li, Yuzhong Yan, Kerong Wang,
//   Ling-Qi Yan, Xiaogang Jin, "Lightweight, Edge-Aware, and Temporally Consistent Supersampling for Mobile
//   Real-Time Rendering", ACM TOG 44(6) (SIGGRAPH Asia 2025), DOI 10.1145/3763348.
// Super-resolution (1_LUT_VSR): per 2x2 low-res patch a depth ternary pattern gives a structural edge
// direction (intra-pixel object coverage, 13 classes); edge patches index the trained edge LUT by the
// direction of the patch and its two neighbours along the edge, non-edge patches index the gradient-guided
// LUT by quantised luminance gradient direction/strength. Each LUT entry holds four 4x4 filters (one per 2x
// sub-pixel; LUT baked from the official E/nE checkpoints, 8-bit, zero-run-length coded below). Temporal sample
// accumulation (VSR_Infer) on the 2x grid: closest-depth 3x3 motion dilation, bicubic history warp, depth
// rejection, 3x3 neighbourhood clamp, 0.2/0.8 blend; the 2x grid is resampled to the output size (exact at
// scale 0.5). Frame interpolation (2_FG): hierarchical block-matching optical flow on the shadow mask (full
// search, candidate upscale, 4-round refinement, row-recursive 3DRS), per-block flow-vs-motion-vector
// selection, quadratic-motion forward reprojection (depth-tested GL_POINTS scatter replaces InterlockedMax on
// packed depth words), hole fill and bidirectional Catmull-Rom warp (the official 128x128 sample LUT is a
// Catmull-Rom kernel). Compute-shader group logic is re-expressed as one fragment per block / pixel.
// Baselines in the same class: "bilinear" (spatial) and "taa" (plain jittered TAA upscale).
import * as THREE from "three";
import { Pass, FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { VelocityBuffer, halton, renderWithJitter } from "../action-3d/VelocityBuffer.js";

const _clearColor = new THREE.Color();
const T1_LUT_DIM = 13;
// 1_LUT_VSR/1img2pth_data.py (Scale == 2): per-frame jitter in 2x-grid pixels.
const T1_JITTER_U = [1, 0, 1, 1, 0, 1, 0, 0];
const T1_JITTER_V = [1, 0, 1, 0, 1, 0, 1, 0];
let _t1Lut = null;

/**
 * Decodes the Mob-SS super-resolution LUT (13 x 13 x 13 entries x 4 sub-pixels x 16 taps, each 4x4 filter
 * renormalised to sum 1) into a cached `Float32Array` laid out `[entry][subpixel][ky][kx]`.
 */
export function decodeT1Lut() {
  if (_t1Lut) return _t1Lut;
  const n = T1_LUT_DIM * T1_LUT_DIM * T1_LUT_DIM * 64;
  const bin = typeof atob === "function" ? atob(T1_LUT_B64) : Buffer.from(T1_LUT_B64, "base64").toString("binary");
  const bytes = new Uint8Array(n);
  let o = 0;
  for (let i = 0; i < bin.length && o < n; i++) {
    const b = bin.charCodeAt(i);
    if (b === 0) o += bin.charCodeAt(++i);
    else bytes[o++] = b;
  }
  const out = new Float32Array(n);
  const nonEdge = T1_LUT_DIM * T1_LUT_DIM * 64;
  for (let i = 0; i < n; i++) out[i] = i < nonEdge ? (bytes[i] - 40) / 255 : bytes[i] / 255;
  for (let k = 0; k < n; k += 16) {
    let s = 0;
    for (let t = 0; t < 16; t++) s += out[k + t];
    if (Math.abs(s) > 1e-6) for (let t = 0; t < 16; t++) out[k + t] /= s;
  }
  _t1Lut = out;
  return out;
}

const FSQ_VERTEX = /* glsl */ `
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const GLSL_COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
vec3 encodeSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
// Reversible display-like encoding (gamma 2.2, HDR-safe): the Mob-SS LUT and accumulation operate on 8-bit
// display-referred images, so linear inputs are reconstructed in this domain.
vec3 encodeGamma(vec3 c) { return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2)); }
vec3 decodeGamma(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }
float cubicK(float x, float A) {
  x = abs(x);
  if (x <= 1.0) return ((A + 2.0) * x - (A + 3.0)) * x * x + 1.0;
  if (x < 2.0) return ((A * x - 5.0 * A) * x + 8.0 * A) * x - 4.0 * A;
  return 0.0;
}
// Separable 4x4 cubic-convolution sample (edge clamp). A = -0.75: torch grid_sample bicubic; A = -0.5: Catmull-Rom.
vec4 sampleCubic(sampler2D tex, vec2 uv, float A) {
  ivec2 size = textureSize(tex, 0);
  vec2 p = uv * vec2(size) - 0.5;
  vec2 f = floor(p);
  vec2 t = p - f;
  ivec2 i0 = ivec2(f);
  float wx[4] = float[4](cubicK(t.x + 1.0, A), cubicK(t.x, A), cubicK(1.0 - t.x, A), cubicK(2.0 - t.x, A));
  float wy[4] = float[4](cubicK(t.y + 1.0, A), cubicK(t.y, A), cubicK(1.0 - t.y, A), cubicK(2.0 - t.y, A));
  vec4 acc = vec4(0.0);
  float ws = 0.0;
  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      ivec2 q = clamp(i0 + ivec2(x - 1, y - 1), ivec2(0), size - 1);
      float w = wx[x] * wy[y];
      acc += texelFetch(tex, q, 0) * w;
      ws += w;
    }
  }
  return acc / ws;
}
`;

// ---------------------------------------------------------------------------------------------------------
// Super-resolution shaders (1_LUT_VSR/utils/utils.py ported; image coordinates are row-down like the source).
// ---------------------------------------------------------------------------------------------------------

const T1_FEATURE_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tColor;
uniform sampler2D tVelocity;
uniform float uDepthScale;
uniform float uDynamicBias;
uniform float uEdgeThreshold;
uniform bool uLinearInput;
layout(location = 0) out vec4 outFeature;

const int DIRECTION_LUT[81] = int[81](
  6, 6, 6, 6, 6, 6, 6, 6, 0, 2, 2, 2, 0, 0, 9, 0, 0, 8, 5, 5,
  5, 0, 0, 1, 0, 0, 8, 3, 0, 0, 3, 0, 0, 3, 11, 8, 10, 0, 0, 0, 0,
  0, 0, 0, 8, 5, 5, 5, 0, 0, 1, 0, 0, 8, 7, 0, 0, 7, 0, 0, 7, 4, 8,
  7, 0, 0, 7, 0, 0, 7, 4, 8, 0, 5, 5, 7, 12, 1, 7, 4, 8);

ivec2 gSize;
vec4 fetchImg(sampler2D t, ivec2 ip) {
  ip = clamp(ip, ivec2(0), gSize - 1);
  return texelFetch(t, ivec2(ip.x, gSize.y - 1 - ip.y), 0);
}
float revDepth(ivec2 ip) {
  vec4 v = fetchImg(tVelocity, ip);
  return uDepthScale / max(v.z, 1e-4) + uDynamicBias * v.w;
}
int tern(float d) { return d > uEdgeThreshold ? 1 : (d < -uEdgeThreshold ? -1 : 0); }
// direction_cal(): ternary pattern of the 2x2 patch whose top-left pixel is ip.
int depthDirection(ivec2 ip) {
  ip = clamp(ip, ivec2(0), gSize - 2);
  float c = revDepth(ip);
  float r = revDepth(ip + ivec2(1, 0));
  float b = revDepth(ip + ivec2(0, 1));
  float br = revDepth(ip + ivec2(1, 1));
  int code = (tern(c - r) + 1) * 27 + (tern(c - b) + 1) * 9 + (tern(b - br) + 1) * 3 + (tern(r - br) + 1);
  return DIRECTION_LUT[code];
}
int reflectIdx(int i, int n) { return i < 0 ? -i : (i >= n ? 2 * n - 2 - i : i); }
float luma(ivec2 ip) {
  ip = ivec2(reflectIdx(ip.x, gSize.x), reflectIdx(ip.y, gSize.y));
  vec3 c = fetchImg(tColor, ip).rgb;
  if (uLinearInput) c = encodeGamma(c);
  return 0.5 * (c.b + c.r) + c.g;
}
void main() {
  gSize = textureSize(tColor, 0);
  ivec2 ip = ivec2(int(gl_FragCoord.x), gSize.y - 1 - int(gl_FragCoord.y));
  ip = clamp(ip, ivec2(0), gSize - 2);
  int d0 = depthDirection(ip);
  int d1 = 0;
  int d2 = 0;
  if (d0 != 0) {
    // gather_directional_neighbors(): (dx, dy) of the two neighbours along the structural direction.
    ivec2 a = ivec2(0);
    if (d0 == 1) a = ivec2(-1, 0);
    else if (d0 == 2) a = ivec2(0, -1);
    else if (d0 == 3) a = ivec2(1, 0);
    else if (d0 == 4) a = ivec2(0, 1);
    else if (d0 == 5 || d0 == 9) a = ivec2(-1, -1);
    else if (d0 == 6 || d0 == 10) a = ivec2(1, -1);
    else if (d0 == 7 || d0 == 11) a = ivec2(1, 1);
    else a = ivec2(-1, 1);
    d1 = depthDirection(ip + a);
    d2 = depthDirection(ip - a);
  } else {
    // compute_direction_and_strength_map() on the 4x4 luminance stencil around the patch.
    float bL = luma(ip + ivec2(0, -1));
    float cL = luma(ip + ivec2(1, -1));
    float eL = luma(ip + ivec2(-1, 0));
    float fL = luma(ip);
    float gL = luma(ip + ivec2(1, 0));
    float hL = luma(ip + ivec2(2, 0));
    float iL = luma(ip + ivec2(-1, 1));
    float jL = luma(ip + ivec2(0, 1));
    float kL = luma(ip + ivec2(1, 1));
    float lL = luma(ip + ivec2(2, 1));
    float nL = luma(ip + ivec2(0, 2));
    float oL = luma(ip + ivec2(1, 2));
    float dx = (gL - eL) + (kL - iL) + (hL - fL) + (lL - jL);
    float dy = (jL - bL) + (kL - cL) + (nL - fL) + (oL - gL);
    float dir = dx / (abs(dx) + abs(dy) + 1e-6);
    float strength = sqrt(dx * dx + dy * dy + 1e-6);
    d1 = int(clamp(floor((dir + 1.0) * 6.0 + 0.5), 0.0, 12.0));
    d2 = int(clamp(floor(strength * 6.0 + 0.5), 0.0, 12.0));
  }
  outFeature = vec4(float(d0 * 169 + d1 * 13 + d2), float(d0), 0.0, 1.0);
}
`;

const T1_ISR_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tColor;
uniform sampler2D tFeature;
uniform sampler2D tLut;
uniform bool uLinearInput;
layout(location = 0) out vec4 outColor;
void main() {
  ivec2 lr = textureSize(tColor, 0);
  ivec2 hr = lr * 2;
  ivec2 X = ivec2(int(gl_FragCoord.x), hr.y - 1 - int(gl_FragCoord.y));
  X = clamp(X, ivec2(1), hr - 2);
  ivec2 tile = (X - 1) >> 1;
  ivec2 sub = (X - 1) & 1;
  int entry = int(texelFetch(tFeature, ivec2(tile.x, lr.y - 1 - tile.y), 0).r + 0.5);
  int col = (sub.y * 2 + sub.x) * 4;
  vec4 acc = vec4(0.0);
  for (int ky = 0; ky < 4; ky++) {
    vec4 w = texelFetch(tLut, ivec2(col + ky, entry), 0);
    for (int kx = 0; kx < 4; kx++) {
      ivec2 q = clamp(tile + ivec2(kx - 1, ky - 1), ivec2(0), lr - 1);
      vec3 c = texelFetch(tColor, ivec2(q.x, lr.y - 1 - q.y), 0).rgb;
      acc.rgb += w[kx] * (uLinearInput ? encodeGamma(c) : c);
    }
  }
  outColor = vec4(max(acc.rgb, vec3(0.0)), 1.0);
}
`;

// VSR_Infer() temporal sample accumulation on the 2x ISR grid (jitter-compensated sampling of the current
// ISR frame; exact texel fetches for the whole-pixel Mob-SS jitter).
const T1_ACCUM_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tCurrent;
uniform sampler2D tVelocity;
uniform sampler2D tHistory;
uniform vec2 uJitterUv;
uniform vec2 uOutSize;
uniform float uAlpha;
uniform float uDepthScale;
uniform float uDynamicBias;
uniform float uDepthReject;
uniform bool uHasHistory;
layout(location = 0) out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uOutSize;
  vec2 suv = uv + uJitterUv;
  vec3 cur = texture(tCurrent, suv).rgb;
  float centerRev = 0.0;
  float best = -1.0;
  vec2 mv = vec2(0.0);
  vec3 mn = vec3(1e20);
  vec3 mx = vec3(-1e20);
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 o = vec2(float(dx), float(dy)) / uOutSize;
      vec4 v = texture(tVelocity, suv + o);
      float rev = uDepthScale / max(v.z, 1e-4) + uDynamicBias * v.w;
      if (dx == 0 && dy == 0) centerRev = rev;
      if (rev > best) { best = rev; mv = v.xy; }
      vec3 c = texture(tCurrent, suv + o).rgb;
      mn = min(mn, c);
      mx = max(mx, c);
    }
  }
  vec2 puv = uv - mv;
  vec4 hist = vec4(cur, centerRev);
  if (uHasHistory && all(greaterThanEqual(puv, vec2(0.0))) && all(lessThanEqual(puv, vec2(1.0)))) {
    hist = sampleCubic(tHistory, puv, -0.75);
  }
  vec3 h = abs(hist.a - centerRev) > uDepthReject ? cur : hist.rgb;
  h = clamp(h, mn, mx);
  outColor = vec4(mix(h, cur, uAlpha), centerRev);
}
`;

// Baseline: plain jittered TAA upscale (Karis 2014 / UE4 TAAU style): the current frame is the
// Blackman-Harris-like weighted (exp(-2.29 (k d)^2), d in input/render pixels, k = `taaKernelScale`) mean of
// the 3x3 jittered low-res samples, the history is reprojected with closest-depth motion and Catmull-Rom
// filtering, clamped to the 3x3 min/max and blended with alpha scaled by the nearest sample's weight.
const TAA_ACCUM_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tColor;
uniform sampler2D tVelocity;
uniform sampler2D tHistory;
uniform vec2 uJitterUv;
uniform vec2 uOutSize;
uniform float uAlpha;
uniform float uKernelScale;
uniform bool uHasHistory;
layout(location = 0) out vec4 outColor;
void main() {
  ivec2 lr = textureSize(tColor, 0);
  vec2 lrF = vec2(lr);
  vec2 uv = gl_FragCoord.xy / uOutSize;
  vec2 suv = uv + uJitterUv;
  ivec2 c = clamp(ivec2(floor(suv * lrF)), ivec2(0), lr - 1);
  vec3 mn = vec3(1e20);
  vec3 mx = vec3(-1e20);
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  float wmax = 0.0;
  float bestZ = 1e20;
  vec2 mv = vec2(0.0);
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 q = clamp(c + ivec2(dx, dy), ivec2(0), lr - 1);
      vec3 s = texelFetch(tColor, q, 0).rgb;
      vec2 d = (vec2(q) + 0.5) - suv * lrF;
      float w = exp(-2.29 * uKernelScale * uKernelScale * dot(d, d));
      sum += s * w;
      wsum += w;
      wmax = max(wmax, w);
      mn = min(mn, s);
      mx = max(mx, s);
      vec4 v = texelFetch(tVelocity, q, 0);
      if (v.z < bestZ) { bestZ = v.z; mv = v.xy; }
    }
  }
  vec3 cur = sum / max(wsum, 1e-6);
  vec2 puv = uv - mv;
  if (!uHasHistory || any(lessThan(puv, vec2(0.0))) || any(greaterThan(puv, vec2(1.0)))) {
    outColor = vec4(cur, 1.0);
    return;
  }
  vec3 h = clamp(sampleCubic(tHistory, puv, -0.5).rgb, mn, mx);
  outColor = vec4(mix(h, cur, uAlpha * wmax), 1.0);
}
`;

const RESAMPLE_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tSrc;
uniform vec2 uJitterUv;
uniform bool uOpaque;
uniform bool uDecode;
in vec2 vUv;
layout(location = 0) out vec4 outColor;
void main() {
  vec4 c = texture(tSrc, vUv + uJitterUv);
  if (uDecode) c.rgb = decodeGamma(c.rgb);
  outColor = uOpaque ? vec4(c.rgb, 1.0) : c;
}
`;

// ---------------------------------------------------------------------------------------------------------
// Frame interpolation shaders (2_FG/source/shaders/*.hlsl ported; GL texel coordinates, flow = prev - cur px).
// ---------------------------------------------------------------------------------------------------------

const FG_COPY_SHADOW_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tSrc;
uniform bool uHasSrc;
in vec2 vUv;
layout(location = 0) out vec4 outColor;
void main() {
  float s = uHasSrc ? texture(tSrc, vUv).a : 0.0;
  outColor = vec4(s, s, s, 1.0);
}
`;

// dilate.hlsl + process_depth.hlsl (+ unpack/process_mv): closest-depth diagonal dilation of depth,
// dynamic mask and motion; FG depth = 0.1 * reversed depth, dynamic pixels +0.01.
const FG_DILATE_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tVelocity;
uniform float uDepthScale;
layout(location = 0) out vec4 outDilated;
ivec2 gSize;
float fgDepthAt(ivec2 p) {
  if (any(lessThan(p, ivec2(0))) || any(greaterThanEqual(p, gSize))) return 0.0;
  return 0.1 * uDepthScale / max(texelFetch(tVelocity, p, 0).z, 1e-4);
}
void main() {
  gSize = textureSize(tVelocity, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  float deviceZ = fgDepthAt(p);
  vec4 depths = vec4(fgDepthAt(p + ivec2(-1, -1)), fgDepthAt(p + ivec2(1, -1)), fgDepthAt(p + ivec2(-1, 1)), fgDepthAt(p + ivec2(1, 1)));
  ivec2 off = ivec2(1, 1);
  int offXx = 1;
  if (depths.x > depths.y) offXx = -1;
  if (depths.z > depths.w) off.x = -1;
  float dxy = max(depths.x, depths.y);
  float dzw = max(depths.z, depths.w);
  if (dxy > dzw) { off.y = -1; off.x = offXx; }
  float dmax = max(dxy, dzw);
  ivec2 src = p;
  float closest = deviceZ;
  if (dmax > deviceZ) { src = p + off; closest = dmax; }
  vec4 v = texelFetch(tVelocity, src, 0);
  float dynamic = v.w > 0.5 ? 1.0 : 0.0;
  outDilated = vec4(v.xy, closest + 0.01 * dynamic, dynamic);
}
`;

// dilate_shadow.hlsl
const FG_DILATE_SHADOW_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tShadow;
layout(location = 0) out vec4 outColor;
void main() {
  ivec2 size = textureSize(tShadow, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  float s = texelFetch(tShadow, p, 0).r;
  if (s <= 0.1) {
    for (int i = 0; i < 9; i++) {
      if (i == 4) continue;
      ivec2 q = clamp(p + ivec2(i / 3 - 1, i % 3 - 1), ivec2(0), size - 1);
      float t = texelFetch(tShadow, q, 0).r;
      if (t > 0.1) { s = t; break; }
    }
  }
  outColor = vec4(s, s, s, 1.0);
}
`;

const FG_FLOW_COMMON = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tRef;
uniform sampler2D tTarget;
uniform int uLevel;
ivec2 gDim;
float shRef(ivec2 p) { return texelFetch(tRef, clamp(p, ivec2(0), gDim - 1), uLevel).r; }
float shTgt(ivec2 p) { return texelFetch(tTarget, clamp(p, ivec2(0), gDim - 1), uLevel).r; }
// 8x8 block SAD of the reference block at o against the target block at o + f (64 when out of screen).
float blockLoss(ivec2 o, ivec2 f) {
  ivec2 t = o + f;
  if (t.x < 0 || t.y < 0 || t.x > gDim.x - 8 || t.y > gDim.y - 8) return 64.0;
  float loss = 0.0;
  for (int i = 0; i < 8; i++) {
    for (int j = 0; j < 8; j++) loss += abs(shRef(o + ivec2(j, i)) - shTgt(t + ivec2(j, i)));
  }
  return loss;
}
`;

// basic_BMA.hlsl: exhaustive +-8 search at the coarsest level.
const FG_BMA_FRAGMENT = /* glsl */ `
${FG_FLOW_COMMON}
layout(location = 0) out vec4 outFlow;
void main() {
  gDim = textureSize(tRef, uLevel);
  ivec2 o = ivec2(gl_FragCoord.xy) * 8;
  if (blockLoss(o, ivec2(0)) < 0.2) { outFlow = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float minLoss = 64.0;
  ivec2 bestF = ivec2(0);
  for (int y = -8; y <= 8; y++) {
    for (int x = -8; x <= 8; x++) {
      ivec2 f = ivec2(x, y);
      float l = blockLoss(o, f);
      if (l < 64.0) l += length(vec2(f)) / 4.0;
      if (l < minLoss) { minLoss = l; bestF = f; }
    }
  }
  outFlow = vec4(vec2(bestF), 0.0, 1.0);
}
`;

// upscale_4x4x4.hlsl: pick the best of the 4 nearest coarse vectors (SAD of packed 8-bit luma at the coarse
// level, 4x4 block, length penalty), or zero when the zero vector is at least as good; output 2x the vector.
const FG_UPSCALE_FRAGMENT = /* glsl */ `
${FG_FLOW_COMMON}
uniform sampler2D tOldFlow;
layout(location = 0) out vec4 outFlow;
float luma8(sampler2D t, ivec2 p) { return floor(texelFetch(t, clamp(p, ivec2(0), gDim - 1), uLevel).r * 255.0 + 0.001); }
void main() {
  gDim = textureSize(tRef, uLevel);
  ivec2 g = ivec2(gl_FragCoord.xy);
  ivec2 oldSize = textureSize(tOldFlow, 0);
  float flow0Sad = 0.0;
  for (int n = 0; n < 4; n++) {
    for (int i = 0; i < 4; i++) {
      ivec2 q = g * 4 + ivec2(i, n);
      flow0Sad += abs(luma8(tRef, q) - luma8(tTarget, q));
    }
  }
  float bestSad = 1e20;
  ivec2 bestV = ivec2(0);
  for (int z = 0; z < 4; z++) {
    ivec2 off = ivec2(z % 2 - 1 + g.x % 2, z / 2 - 1 + g.y % 2);
    ivec2 src = clamp(g / 2 + off, ivec2(0), oldSize - 1);
    ivec2 nv = ivec2(round(texelFetch(tOldFlow, src, 0).xy));
    float sad = 0.0;
    for (int n = 0; n < 4; n++) {
      for (int i = 0; i < 4; i++) {
        ivec2 q = g * 4 + ivec2(i, n);
        sad += abs(luma8(tRef, q) - luma8(tTarget, q + nv));
      }
    }
    sad += floor(length(vec2(nv)) * 4.0);
    if (sad < bestSad) { bestSad = sad; bestV = nv; }
  }
  vec2 outV = flow0Sad <= bestSad ? vec2(0.0) : vec2(bestV * 2);
  outFlow = vec4(outV, 0.0, 1.0);
}
`;

// update_4x4.hlsl: 4-round refinement (+-4 / +-2 / +-1 steps with stay bonuses and length penalty).
const FG_UPDATE_FRAGMENT = /* glsl */ `
${FG_FLOW_COMMON}
uniform sampler2D tFlow;
layout(location = 0) out vec4 outFlow;
const ivec2 DIRS[5] = ivec2[5](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1), ivec2(0, 0));
ivec2 gO;
// argmin over the 5 (or 4) moves of base + dir * step; stayBonus is subtracted from the zero move.
ivec2 bestMove(ivec2 base, int stepLen, int count, float stayBonus, out float minLoss) {
  minLoss = 64.0;
  ivec2 best = base;
  for (int k = 0; k < 5; k++) {
    if (k >= count) break;
    ivec2 f = base + DIRS[k] * stepLen;
    float l = blockLoss(gO, f);
    if (k == 4) l -= stayBonus;
    if (l < minLoss) { minLoss = l; best = f; }
  }
  return best;
}
void main() {
  gDim = textureSize(tRef, uLevel);
  ivec2 b = ivec2(gl_FragCoord.xy);
  gO = b * 8;
  ivec2 old = ivec2(round(texelFetch(tFlow, b, 0).xy));
  float m4, m02, m42, m01, m21, mOut;
  ivec2 best4 = bestMove(old, 4, 4, 0.0, m4);
  ivec2 best02 = bestMove(old, 2, 4, 0.0, m02);
  ivec2 best42 = bestMove(best4, 2, 5, 0.25, m42);
  if (best42 == best4) m42 += 0.25;
  ivec2 best2 = m42 < m02 ? best42 : best02;
  ivec2 best01 = bestMove(old, 1, 5, 0.125, m01);
  if (best01 == old) m01 += 0.125;
  ivec2 best21 = bestMove(best2, 1, 5, 0.125, m21);
  if (best21 == best2) m21 += 0.125;
  ivec2 best1 = (m21 + length(vec2(best21 - old)) / 4.0 < m01 + length(vec2(best01 - old)) / 4.0) ? best21 : best01;
  ivec2 outV = bestMove(best1, 1, 5, 0.125, mOut);
  outFlow = vec4(vec2(outV), 0.0, 1.0);
}
`;

// 3drs_modify_2x1.hlsl: row-recursive 3D recursive search; rows are processed top to bottom (one draw each),
// candidates come from the upper-left / upper-right blocks of the already-processed row and the block itself.
const FG_3DRS_FRAGMENT = /* glsl */ `
${FG_FLOW_COMMON}
uniform sampler2D tFlow;
uniform int uRow;
layout(location = 0) out vec4 outFlow;
const ivec2 DIRS[5] = ivec2[5](ivec2(0, 0), ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
void main() {
  ivec2 b = ivec2(gl_FragCoord.xy);
  vec4 self = texelFetch(tFlow, b, 0);
  if (b.y != uRow) { outFlow = self; return; }
  gDim = textureSize(tRef, uLevel);
  ivec2 fs = textureSize(tFlow, 0);
  ivec2 o = b * 8;
  float minL[3];
  ivec2 bestF[3];
  for (int z = 0; z < 3; z++) {
    ivec2 pos = b + (z == 0 ? ivec2(-1, 1) : (z == 1 ? ivec2(1, 1) : ivec2(0)));
    minL[z] = 1e20;
    bestF[z] = ivec2(0);
    if (pos.x < 0 || pos.y < 0 || pos.x >= fs.x || pos.y >= fs.y) continue;
    ivec2 base = ivec2(round(texelFetch(tFlow, pos, 0).xy));
    minL[z] = 64.0;
    bestF[z] = base;
    for (int k = 0; k < 5; k++) {
      ivec2 f = base + DIRS[k];
      float l = blockLoss(o, f);
      if (l < 64.0 && k != 0) l += 0.125;
      if (l < minL[z]) { minL[z] = l; bestF[z] = f; }
    }
  }
  float ms = minL[0] <= minL[1] ? minL[0] : minL[1];
  ivec2 bs = minL[0] <= minL[1] ? bestF[0] : bestF[1];
  ivec2 outV;
  if (bestF[2] == ivec2(0)) outV = ms < minL[2] ? bs : bestF[2];
  else outV = ms <= minL[2] + 1.0 ? bs : bestF[2];
  outFlow = vec4(vec2(outV), 0.0, 1.0);
}
`;

// select_mv_or_flow_release.hlsl: per 8x8 block, flow wins when its shadow SAD beats the motion vectors' by 3.
const FG_SELECT_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tFlow;
uniform sampler2D tDilated;
uniform sampler2D tRefShadow;
uniform sampler2D tTargetShadow;
layout(location = 0) out vec4 outSelect;
void main() {
  ivec2 b = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(tRefShadow, 0);
  vec2 sizeF = vec2(size);
  vec2 flow = texelFetch(tFlow, b, 0).xy;
  float flowSad = 0.0;
  float mvSad = 0.0;
  for (int i = 0; i < 8; i++) {
    for (int j = 0; j < 8; j++) {
      ivec2 p = min(b * 8 + ivec2(j, i), size - 1);
      vec2 uv = (vec2(p) + 0.5) / sizeF;
      vec2 mvUv = uv - texelFetch(tDilated, p, 0).xy;
      if (any(lessThan(mvUv, vec2(0.0))) || any(greaterThan(mvUv, vec2(1.0)))) {
        flowSad += 10.0;
      } else {
        float r = texelFetch(tRefShadow, p, 0).r;
        flowSad += abs(r - textureLod(tTargetShadow, uv + flow / sizeF, 0.0).r);
        mvSad += abs(r - textureLod(tTargetShadow, mvUv, 0.0).r);
      }
    }
  }
  outSelect = vec4(flowSad < mvSad - 3.0 ? 1.0 : 0.0, 0.0, 0.0, 1.0);
}
`;

// selected_motion_filter_release.hlsl (+ process_mv): fused per-pixel motion in UV units.
const FG_FILTER_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tFlow;
uniform sampler2D tSelect;
uniform sampler2D tDilated1;
uniform sampler2D tDilated0;
uniform sampler2D tShadowDil1;
uniform sampler2D tShadowDil0;
uniform bool uUseFlow;
layout(location = 0) out vec4 outMotion;
void main() {
  ivec2 size = textureSize(tDilated1, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 d1 = texelFetch(tDilated1, p, 0);
  vec2 mv = d1.xy;
  vec2 motion = mv;
  if (uUseFlow) {
    ivec2 q = ivec2(vec2(p) - mv * vec2(size));
    bool qIn = all(greaterThanEqual(q, ivec2(0))) && all(lessThan(q, size));
    float refShadow = texelFetch(tShadowDil1, p, 0).r;
    float targetShadow = texelFetch(tShadowDil0, p, 0).r;
    float mvRefShadow = qIn ? texelFetch(tShadowDil0, q, 0).r : 0.0;
    float flowValid = max(refShadow, targetShadow);
    float mvWrong = max(refShadow, mvRefShadow);
    float dynamicArea = max(d1.w, qIn ? texelFetch(tDilated0, q, 0).w : 0.0);
    float sel = texelFetch(tSelect, min(p / 8, textureSize(tSelect, 0) - 1), 0).r;
    if (sel > 0.5 && dynamicArea == 0.0 && mvWrong > 0.1) {
      vec2 uv = (vec2(p) + 0.5) / vec2(size);
      motion = flowValid > 0.1 ? -texture(tFlow, uv).xy / vec2(size) : vec2(0.0);
    }
  }
  outMotion = vec4(motion, 0.0, 1.0);
}
`;

// reproject_i.hlsl: forward scatter of frame-1 pixels to the intermediate time with quadratic motion; the
// depth test (nearest FG depth + 0.01 shadow bias wins) replaces InterlockedMax on depth-major packed words.
const FG_REPROJECT_VERTEX = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D tMotion1;
uniform sampler2D tMotion0;
uniform sampler2D tDilated1;
uniform sampler2D tShadow1;
uniform vec4 uDelta;
out vec4 vData;
void main() {
  ivec2 size = textureSize(tMotion1, 0);
  ivec2 s = ivec2(gl_VertexID % size.x, gl_VertexID / size.x);
  vec2 sizeF = vec2(size);
  vec2 uv = (vec2(s) + 0.5) / sizeF;
  vec2 mv1 = texelFetch(tMotion1, s, 0).xy;
  ivec2 p0 = ivec2((uv - mv1) * sizeF);
  bool p0In = all(greaterThanEqual(p0, ivec2(0))) && all(lessThan(p0, size));
  vec2 mv0 = p0In ? texelFetch(tMotion0, p0, 0).xy : vec2(0.0);
  vec2 uvDelta = uv + (-1.0 + uDelta.y + uDelta.w) * mv1 + (uDelta.y - uDelta.w) * mv0;
  gl_PointSize = 1.0;
  if (any(lessThan(uvDelta, vec2(0.0))) || any(greaterThan(uvDelta, vec2(1.0)))) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vData = vec4(0.0);
    return;
  }
  ivec2 pd = min(ivec2(uvDelta * sizeF), size - 1);
  float depth = clamp(texelFetch(tDilated1, s, 0).z + 0.01 * texelFetch(tShadow1, s, 0).r, 0.0, 1.0);
  gl_Position = vec4((vec2(pd) + 0.5) / sizeF * 2.0 - 1.0, 1.0 - 2.0 * depth, 1.0);
  vData = vec4(vec2(s), depth, 1.0);
}
`;

const FG_REPROJECT_FRAGMENT = /* glsl */ `
precision highp float;
in vec4 vData;
layout(location = 0) out vec4 outData;
void main() { outData = vData; }
`;

// fill.hlsl: fill holes / thin occluders from the nearest valid neighbour unless a quadrant is uncovered.
const FG_FILL_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tReprojection;
layout(location = 0) out vec4 outData;
void main() {
  ivec2 size = textureSize(tReprojection, 0);
  ivec2 pos = ivec2(gl_FragCoord.xy);
  vec4 center = texelFetch(tReprojection, pos, 0);
  float centerDepth = center.a > 0.5 ? center.z : 0.0;
  float nearestDepth = 0.0;
  vec4 selected = vec4(0.0);
  int mask = 1 << 4;
  for (int idx = 0; idx < 9; idx++) {
    if (idx == 4) continue;
    ivec2 np = pos + ivec2(idx / 3 - 1, idx % 3 - 1);
    if (any(lessThan(np, ivec2(0))) || any(greaterThanEqual(np, size))) continue;
    vec4 nd = texelFetch(tReprojection, np, 0);
    bool valid = nd.a > 0.5;
    float depth = valid ? nd.z : 0.0;
    if (valid && depth - centerDepth > 0.0005) {
      if (depth > nearestDepth) { nearestDepth = depth; selected = nd; }
    } else {
      mask |= 1 << idx;
    }
  }
  const int ul = (1 << 0) | (1 << 1) | (1 << 3) | (1 << 4);
  const int ur = (1 << 1) | (1 << 2) | (1 << 4) | (1 << 5);
  const int ll = (1 << 3) | (1 << 4) | (1 << 6) | (1 << 7);
  const int lr = (1 << 4) | (1 << 5) | (1 << 7) | (1 << 8);
  bool reject = (mask & ul) == ul || (mask & ur) == ur || (mask & ll) == ll || (mask & lr) == lr;
  outData = reject ? (center.a > 0.5 ? center : vec4(0.0)) : selected;
}
`;

// warp_i.hlsl: backward bicubic fetch of both frames along the (quadratic) motion and occlusion-aware choice.
const FG_WARP_FRAGMENT = /* glsl */ `
${GLSL_COMMON}
uniform sampler2D tFilled;
uniform sampler2D tColor1;
uniform sampler2D tColor0;
uniform sampler2D tDilated1;
uniform sampler2D tDilated0;
uniform sampler2D tMotion1;
uniform sampler2D tMotion0;
uniform vec4 uDelta;
uniform float uDepthThreshold;
uniform float uColorThreshold;
uniform bool uLinearInput;
layout(location = 0) out vec4 outColor;
bool outside(vec2 uv) { return any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0))); }
void main() {
  ivec2 present = textureSize(tColor1, 0);
  ivec2 render = textureSize(tFilled, 0);
  vec2 renderF = vec2(render);
  ivec2 pos = ivec2(gl_FragCoord.xy);
  vec2 uv = (vec2(pos) + 0.5) / vec2(present);
  ivec2 sp = min(ivec2(vec2(pos) * renderF / vec2(present)), render - 1);
  vec4 data = texelFetch(tFilled, sp, 0);
  vec2 t0, t1;
  if (data.a < 0.5) {
    vec2 mv1 = texelFetch(tMotion0, sp, 0).xy;
    t1 = uv + mv1 * (1.0 - uDelta.x);
    t0 = uv - mv1 * uDelta.x;
  } else {
    ivec2 src = ivec2(data.xy + 0.5);
    vec2 mv1 = texelFetch(tMotion1, src, 0).xy;
    vec2 uvT1 = (vec2(src) + 0.5) / renderF;
    ivec2 p0 = ivec2((uvT1 - mv1) * renderF);
    bool p0In = all(greaterThanEqual(p0, ivec2(0))) && all(lessThan(p0, render));
    vec2 mv0 = p0In ? texelFetch(tMotion0, p0, 0).xy : vec2(0.0);
    t0 = uv + (-uDelta.y - uDelta.w) * mv1 + (-uDelta.y + uDelta.w) * mv0;
    t1 = mv1 + t0;
  }
  vec3 c1 = sampleCubic(tColor1, t1, -0.5).rgb;
  vec3 c0 = sampleCubic(tColor0, t0, -0.5).rgb;
  float depth1 = texelFetch(tDilated1, clamp(ivec2(t1 * renderF), ivec2(0), render - 1), 0).z;
  float depth0 = texelFetch(tDilated0, clamp(ivec2(t0 * renderF), ivec2(0), render - 1), 0).z;
  vec3 color;
  if (outside(t0)) color = c1;
  else if (outside(t1)) color = c0;
  else if (abs(depth0 - depth1) < uDepthThreshold) {
    vec3 e1 = uLinearInput ? encodeSrgb(c1) : c1;
    vec3 e0 = uLinearInput ? encodeSrgb(c0) : c0;
    vec3 cd = abs(e1 - e0);
    float lumaDiff = cd.r * 0.5 + (cd.b * 0.5 + cd.g);
    color = lumaDiff < uColorThreshold ? (uDelta.x < 0.5 ? c0 : c1) : c0;
  } else {
    color = depth1 <= depth0 ? c1 : c0;
  }
  outColor = vec4(max(color, vec3(0.0)), 1.0);
}
`;

function makeQuad(fragmentShader, uniforms, extra = {}) {
  return new FullScreenQuad(new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    uniforms,
    vertexShader: FSQ_VERTEX,
    fragmentShader,
    ...extra,
  }));
}

function makeTarget(w, h, { type = THREE.HalfFloatType, filter = THREE.LinearFilter, mips = false, depth = false } = {}) {
  return new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
    type,
    format: THREE.RGBAFormat,
    minFilter: mips ? THREE.LinearMipmapLinearFilter : filter,
    magFilter: filter,
    generateMipmaps: mips,
    depthBuffer: depth,
    stencilBuffer: false,
  });
}

function drawTo(renderer, target, quad) {
  renderer.setRenderTarget(target);
  quad.render(renderer);
}

/**
 * Mob-SS frame interpolation (2_FG): generates an intermediate frame between the two most recent frames fed to
 * `update()`. Motion = rendered motion vectors fused with block-matching optical flow on the shadow mask, so
 * shadows of moving lights interpolate along their own motion. Works at render resolution, warps at
 * presentation resolution.
 */
export class FrameInterpolator {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {{ renderWidth: number, renderHeight: number, presentWidth?: number, presentHeight?: number,
   *   depthScale?: number, linearInput?: boolean, useFlow?: boolean, depthThreshold?: number,
   *   colorThreshold?: number }} options
   */
  constructor(renderer, {
    renderWidth,
    renderHeight,
    presentWidth = renderWidth,
    presentHeight = renderHeight,
    depthScale = 1,
    linearInput = true,
    useFlow = true,
    depthThreshold = 0.004,
    colorThreshold = 0.01,
  }) {
    this.renderer = renderer;
    this.depthScale = depthScale;
    this.linearInput = linearInput;
    this.useFlow = useFlow;
    this.frameCount = 0;
    this._cur = 0;
    this._targets = [];
    const U = (v) => ({ value: v });

    this._copyColor = makeQuad(RESAMPLE_FRAGMENT, { tSrc: U(null), uJitterUv: U(new THREE.Vector2()), uOpaque: U(true), uDecode: U(false) });
    this._copyShadow = makeQuad(FG_COPY_SHADOW_FRAGMENT, { tSrc: U(null), uHasSrc: U(false) });
    this._dilate = makeQuad(FG_DILATE_FRAGMENT, { tVelocity: U(null), uDepthScale: U(depthScale) });
    this._dilateShadow = makeQuad(FG_DILATE_SHADOW_FRAGMENT, { tShadow: U(null) });
    const flowU = () => ({ tRef: U(null), tTarget: U(null), uLevel: U(0) });
    this._bma = makeQuad(FG_BMA_FRAGMENT, flowU());
    this._upscale = makeQuad(FG_UPSCALE_FRAGMENT, { ...flowU(), tOldFlow: U(null) });
    this._update = makeQuad(FG_UPDATE_FRAGMENT, { ...flowU(), tFlow: U(null) });
    this._rs3d = makeQuad(FG_3DRS_FRAGMENT, { ...flowU(), tFlow: U(null), uRow: U(0) });
    this._select = makeQuad(FG_SELECT_FRAGMENT, { tFlow: U(null), tDilated: U(null), tRefShadow: U(null), tTargetShadow: U(null) });
    this._filter = makeQuad(FG_FILTER_FRAGMENT, {
      tFlow: U(null), tSelect: U(null), tDilated1: U(null), tDilated0: U(null),
      tShadowDil1: U(null), tShadowDil0: U(null), uUseFlow: U(false),
    });
    this._fill = makeQuad(FG_FILL_FRAGMENT, { tReprojection: U(null) });
    this._warp = makeQuad(FG_WARP_FRAGMENT, {
      tFilled: U(null), tColor1: U(null), tColor0: U(null), tDilated1: U(null), tDilated0: U(null),
      tMotion1: U(null), tMotion0: U(null), uDelta: U(new THREE.Vector4()),
      uDepthThreshold: U(depthThreshold), uColorThreshold: U(colorThreshold), uLinearInput: U(linearInput),
    });

    this._reprojectMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      depthTest: true,
      depthWrite: true,
      depthFunc: THREE.LessDepth,
      uniforms: {
        tMotion1: U(null), tMotion0: U(null), tDilated1: U(null), tShadow1: U(null), uDelta: U(new THREE.Vector4()),
      },
      vertexShader: FG_REPROJECT_VERTEX,
      fragmentShader: FG_REPROJECT_FRAGMENT,
    });
    this._pointsGeometry = new THREE.BufferGeometry();
    this._points = new THREE.Points(this._pointsGeometry, this._reprojectMaterial);
    this._points.frustumCulled = false;
    this._pointsScene = new THREE.Scene();
    this._pointsScene.add(this._points);
    this._pointsCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.setSize(renderWidth, renderHeight, presentWidth, presentHeight);
  }

  /** Resizes all internal buffers and forgets history. */
  setSize(renderWidth, renderHeight, presentWidth = renderWidth, presentHeight = renderHeight) {
    for (const t of this._targets) t.dispose();
    this._targets.length = 0;
    const w = Math.max(1, renderWidth | 0);
    const h = Math.max(1, renderHeight | 0);
    this.renderWidth = w;
    this.renderHeight = h;
    this.presentWidth = Math.max(1, presentWidth | 0);
    this.presentHeight = Math.max(1, presentHeight | 0);
    const T = (tw, th, opts) => {
      const t = makeTarget(tw, th, opts);
      this._targets.push(t);
      return t;
    };
    const pair = (fn) => [fn(), fn()];
    this._color = pair(() => T(this.presentWidth, this.presentHeight, { type: THREE.HalfFloatType }));
    this._shadow = pair(() => T(w, h, { type: THREE.UnsignedByteType, mips: true }));
    this._shadowDil = pair(() => T(w, h, { type: THREE.UnsignedByteType, filter: THREE.NearestFilter }));
    this._dilated = pair(() => T(w, h, { type: THREE.FloatType, filter: THREE.NearestFilter }));
    this._motion = pair(() => T(w, h, { type: THREE.FloatType, filter: THREE.NearestFilter }));

    const fw = Math.max(1, w >> 3);
    const fh = Math.max(1, h >> 3);
    let top = 0;
    while (top < 4 && (fw >> (top + 1)) >= 1 && (fh >> (top + 1)) >= 1) top++;
    this._flowTop = top;
    this._flowA = [];
    this._flowB = [];
    for (let l = 0; l <= top; l++) {
      this._flowA.push(T(Math.max(1, fw >> l), Math.max(1, fh >> l), { type: THREE.HalfFloatType, filter: l === 0 ? THREE.LinearFilter : THREE.NearestFilter }));
      this._flowB.push(T(Math.max(1, fw >> l), Math.max(1, fh >> l), { type: THREE.HalfFloatType, filter: l === 0 ? THREE.LinearFilter : THREE.NearestFilter }));
    }
    this._select0 = T(fw, fh, { type: THREE.UnsignedByteType, filter: THREE.NearestFilter });
    this._reprojection = T(w, h, { type: THREE.FloatType, filter: THREE.NearestFilter, depth: true });
    this._filled = T(w, h, { type: THREE.FloatType, filter: THREE.NearestFilter });

    this._pointsGeometry.dispose();
    this._pointsGeometry = new THREE.BufferGeometry();
    this._pointsGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(w * h * 3), 3));
    this._points.geometry = this._pointsGeometry;
    this.frameCount = 0;
  }

  /** Forgets the previous frame. */
  reset() {
    this.frameCount = 0;
  }

  /** The fused per-pixel motion (UV units, `uvCurrent - uvPrevious`) of the latest frame. */
  get motionTexture() {
    return this._motion[this._cur].texture;
  }

  /** Latest flow-vs-motion-vector selection map (1 = optical flow) at 8x8-block resolution. */
  get selectTexture() {
    return this._select0.texture;
  }

  _flowPyramid(ref, tgt) {
    const r = this.renderer;
    const top = this._flowTop;
    const bma = this._bma.material.uniforms;
    bma.tRef.value = ref;
    bma.tTarget.value = tgt;
    bma.uLevel.value = top;
    drawTo(r, this._flowA[top], this._bma);
    let src = this._flowA[top];
    for (let l = top - 1; l >= 0; l--) {
      const up = this._upscale.material.uniforms;
      up.tRef.value = ref;
      up.tTarget.value = tgt;
      up.uLevel.value = l + 1;
      up.tOldFlow.value = src.texture;
      drawTo(r, this._flowA[l], this._upscale);
      if (l === 1) {
        const rs = this._rs3d.material.uniforms;
        rs.tRef.value = ref;
        rs.tTarget.value = tgt;
        rs.uLevel.value = l;
        const rows = this._flowA[l].height;
        let a = this._flowA[l];
        let b = this._flowB[l];
        for (let row = rows - 1; row >= 0; row--) {
          rs.tFlow.value = a.texture;
          rs.uRow.value = row;
          drawTo(r, b, this._rs3d);
          const t = a;
          a = b;
          b = t;
        }
        src = a;
      } else {
        const ud = this._update.material.uniforms;
        ud.tRef.value = ref;
        ud.tTarget.value = tgt;
        ud.uLevel.value = l;
        ud.tFlow.value = this._flowA[l].texture;
        drawTo(r, this._flowB[l], this._update);
        src = this._flowB[l];
      }
    }
    return src;
  }

  /**
   * Feeds a finished frame: `color` (presentation resolution), `velocity` (`VelocityBuffer.texture` at render
   * resolution) and optional `shadow` (`VelocityBuffer.shadowTexture`, alpha = shadow) used for optical flow.
   */
  update(color, velocity, shadow = null) {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const c = (this._cur = this.frameCount > 0 ? 1 - this._cur : this._cur);
    const p = 1 - c;
    this._copyColor.material.uniforms.tSrc.value = color;
    drawTo(r, this._color[c], this._copyColor);
    const cs = this._copyShadow.material.uniforms;
    cs.tSrc.value = shadow;
    cs.uHasSrc.value = !!shadow;
    drawTo(r, this._shadow[c], this._copyShadow);
    this._dilate.material.uniforms.tVelocity.value = velocity;
    this._dilate.material.uniforms.uDepthScale.value = this.depthScale;
    drawTo(r, this._dilated[c], this._dilate);
    this._dilateShadow.material.uniforms.tShadow.value = this._shadow[c].texture;
    drawTo(r, this._shadowDil[c], this._dilateShadow);

    const useFlow = this.useFlow && !!shadow && this.frameCount > 0;
    const f = this._filter.material.uniforms;
    f.uUseFlow.value = useFlow;
    f.tDilated1.value = this._dilated[c].texture;
    f.tDilated0.value = this._dilated[p].texture;
    f.tShadowDil1.value = this._shadowDil[c].texture;
    f.tShadowDil0.value = this._shadowDil[p].texture;
    f.tSelect.value = this._select0.texture;
    f.tFlow.value = this._flowA[0].texture;
    if (useFlow) {
      const flow = this._flowPyramid(this._shadow[c].texture, this._shadow[p].texture);
      const s = this._select.material.uniforms;
      s.tFlow.value = flow.texture;
      s.tDilated.value = this._dilated[c].texture;
      s.tRefShadow.value = this._shadow[c].texture;
      s.tTargetShadow.value = this._shadow[p].texture;
      drawTo(r, this._select0, this._select);
      f.tFlow.value = flow.texture;
    }
    drawTo(r, this._motion[c], this._filter);
    this.frameCount++;
    r.setRenderTarget(prevTarget);
  }

  /**
   * Writes the frame at fraction `delta` (0 = previous, 1 = latest) between the last two `update()` frames into
   * `target` (presentation resolution). Before two frames exist it copies the latest frame.
   */
  interpolate(target, delta = 0.5) {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const c = this._cur;
    const p = 1 - c;
    if (this.frameCount < 2) {
      this._copyColor.material.uniforms.tSrc.value = this._color[c].texture;
      drawTo(r, target, this._copyColor);
      r.setRenderTarget(prevTarget);
      return;
    }
    const dv = this._reprojectMaterial.uniforms.uDelta.value.set(delta, delta * 0.5, delta * 1.5, delta * delta * 0.5);
    const rp = this._reprojectMaterial.uniforms;
    rp.tMotion1.value = this._motion[c].texture;
    rp.tMotion0.value = this._motion[p].texture;
    rp.tDilated1.value = this._dilated[c].texture;
    rp.tShadow1.value = this._shadow[c].texture;
    const prevAutoClear = r.autoClear;
    const prevAlpha = r.getClearAlpha();
    r.getClearColor(_clearColor);
    r.setRenderTarget(this._reprojection);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);
    r.autoClear = false;
    r.render(this._pointsScene, this._pointsCamera);
    r.autoClear = prevAutoClear;
    r.setClearColor(_clearColor, prevAlpha);

    this._fill.material.uniforms.tReprojection.value = this._reprojection.texture;
    drawTo(r, this._filled, this._fill);
    const w = this._warp.material.uniforms;
    w.tFilled.value = this._filled.texture;
    w.tColor1.value = this._color[c].texture;
    w.tColor0.value = this._color[p].texture;
    w.tDilated1.value = this._dilated[c].texture;
    w.tDilated0.value = this._dilated[p].texture;
    w.tMotion1.value = this._motion[c].texture;
    w.tMotion0.value = this._motion[p].texture;
    w.uDelta.value.copy(dv);
    w.uLinearInput.value = this.linearInput;
    drawTo(r, target, this._warp);
    r.setRenderTarget(prevTarget);
  }

  dispose() {
    for (const t of this._targets) t.dispose();
    this._targets.length = 0;
    for (const q of [this._copyColor, this._copyShadow, this._dilate, this._dilateShadow, this._bma, this._upscale,
      this._update, this._rs3d, this._select, this._filter, this._fill, this._warp]) {
      q.material.dispose();
      q.dispose();
    }
    this._reprojectMaterial.dispose();
    this._pointsGeometry.dispose();
  }
}

/** Upscaling modes of `TemporalSupersampler`. */
export const SUPERSAMPLE_MODES = Object.freeze(["t1", "taa", "bilinear", "isr"]);

/**
 * Renders a scene at reduced resolution and reconstructs the presentation resolution with the Mob-SS
 * super-resolution ("t1": edge-aware LUT reconstruction + temporal sample accumulation), the spatial part only
 * ("isr"), or the baselines "taa" (plain jittered TAA upscale, Halton jitter) and "bilinear". T1 follows the
 * official inference (`jitter: false`); `jitter: true` adds the Mob-SS 8-frame 2x-grid jitter pattern. With
 * `interpolation: true` a `FrameInterpolator` keeps the last two outputs for `interpolate()`.
 */
export class TemporalSupersampler {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {{ width?: number, height?: number, scale?: number, mode?: string, jitter?: boolean,
   *   taaJitter?: boolean, jitterPhases?: number, alpha?: number, taaAlpha?: number, taaKernelScale?: number,
   *   depthScale?: number, edgeThreshold?: number,
   *   depthReject?: number, dynamicBias?: number, linearInput?: boolean, interpolation?: boolean,
   *   shadowFlow?: boolean, velocity?: VelocityBuffer }} [options]
   */
  constructor(renderer, {
    width = 256,
    height = 256,
    scale = 0.5,
    mode = "t1",
    jitter = false,
    taaJitter = true,
    jitterPhases = 0,
    alpha = 0.2,
    // Best plain-TAA setting of the grid search in tests/papers/test-temporal-sr.mjs at scale 0.5.
    taaAlpha = 1,
    taaKernelScale = 2,
    depthScale = 1,
    edgeThreshold = 0.02,
    depthReject = 0.03,
    dynamicBias = 0.01,
    linearInput = true,
    interpolation = false,
    shadowFlow = true,
    velocity = null,
  } = {}) {
    this.renderer = renderer;
    this.mode = mode;
    this.jitter = jitter;
    this.taaJitter = taaJitter;
    this.jitterPhases = jitterPhases;
    this.alpha = alpha;
    this.taaAlpha = taaAlpha;
    this.taaKernelScale = taaKernelScale;
    this.depthScale = depthScale;
    this.edgeThreshold = edgeThreshold;
    this.depthReject = depthReject;
    this.dynamicBias = dynamicBias;
    this.linearInput = linearInput;
    this.shadowFlow = shadowFlow;
    this.frameIndex = 0;
    this.jitterOffset = new THREE.Vector2();
    this._scale = scale;
    this._historyValid = false;
    this._hist = 0;
    this._ownsVelocity = !velocity;
    this.velocity = velocity || new VelocityBuffer(renderer, { width: 1, height: 1, shadowMask: interpolation && shadowFlow });

    const lutData = decodeT1Lut();
    this.lutTexture = new THREE.DataTexture(lutData, 16, T1_LUT_DIM * T1_LUT_DIM * T1_LUT_DIM, THREE.RGBAFormat, THREE.FloatType);
    this.lutTexture.needsUpdate = true;

    const U = (v) => ({ value: v });
    this._feature = makeQuad(T1_FEATURE_FRAGMENT, {
      tColor: U(null), tVelocity: U(null), uDepthScale: U(1), uDynamicBias: U(0.01), uEdgeThreshold: U(0.02), uLinearInput: U(true),
    });
    this._isr = makeQuad(T1_ISR_FRAGMENT, { tColor: U(null), tFeature: U(null), tLut: U(this.lutTexture), uLinearInput: U(true) });
    this._t1Accum = makeQuad(T1_ACCUM_FRAGMENT, {
      tCurrent: U(null), tVelocity: U(null), tHistory: U(null), uJitterUv: U(new THREE.Vector2()), uOutSize: U(new THREE.Vector2()),
      uAlpha: U(alpha), uDepthScale: U(1), uDynamicBias: U(0.01), uDepthReject: U(0.03), uHasHistory: U(false),
    });
    this._taaAccum = makeQuad(TAA_ACCUM_FRAGMENT, {
      tColor: U(null), tVelocity: U(null), tHistory: U(null), uJitterUv: U(new THREE.Vector2()), uOutSize: U(new THREE.Vector2()),
      uAlpha: U(taaAlpha), uKernelScale: U(taaKernelScale), uHasHistory: U(false),
    });
    this._resample = makeQuad(RESAMPLE_FRAGMENT, { tSrc: U(null), uJitterUv: U(new THREE.Vector2()), uOpaque: U(true), uDecode: U(false) });

    this._targets = [];
    this.interpolator = null;
    this._interpolationEnabled = interpolation;
    this.setSize(width, height);
  }

  /** Per-axis render scale (e.g. 0.5 = 1/4 of the pixels, Math.SQRT1_2 = 1/2 of the pixels). */
  get scale() {
    return this._scale;
  }

  set scale(s) {
    this._scale = s;
    this.setSize(this.width, this.height);
  }

  /** Final reconstructed image (presentation resolution, RGBA half float). */
  get texture() {
    return this.output.texture;
  }

  get interpolation() {
    return this._interpolationEnabled;
  }

  set interpolation(on) {
    this._interpolationEnabled = !!on;
    if (on && !this.interpolator) this._makeInterpolator();
    this.interpolator?.reset();
  }

  _makeInterpolator() {
    this.interpolator = new FrameInterpolator(this.renderer, {
      renderWidth: this.renderWidth,
      renderHeight: this.renderHeight,
      presentWidth: this.width,
      presentHeight: this.height,
      depthScale: this.depthScale,
      linearInput: this.linearInput,
    });
  }

  /** Resizes the presentation resolution (render resolution follows `scale`) and resets history. */
  setSize(width, height) {
    this.width = Math.max(1, width | 0);
    this.height = Math.max(1, height | 0);
    this.renderWidth = Math.max(8, Math.round(this.width * this._scale));
    this.renderHeight = Math.max(8, Math.round(this.height * this._scale));
    for (const t of this._targets) t.dispose();
    this._targets.length = 0;
    const T = (w, h, opts) => {
      const t = makeTarget(w, h, opts);
      this._targets.push(t);
      return t;
    };
    this.colorTarget = T(this.renderWidth, this.renderHeight, { type: THREE.HalfFloatType, depth: true });
    this._featureTarget = T(this.renderWidth, this.renderHeight, { type: THREE.FloatType, filter: THREE.NearestFilter });
    this._isrTarget = T(this.renderWidth * 2, this.renderHeight * 2, { type: THREE.HalfFloatType });
    // T1 accumulates at the 2x ISR grid (exact for the integer-HR-pixel jitter), TAA at the output grid.
    this._history = [
      T(this.width, this.height, { type: THREE.HalfFloatType }),
      T(this.width, this.height, { type: THREE.HalfFloatType }),
    ];
    this._historyIsr = [
      T(this.renderWidth * 2, this.renderHeight * 2, { type: THREE.HalfFloatType }),
      T(this.renderWidth * 2, this.renderHeight * 2, { type: THREE.HalfFloatType }),
    ];
    this.output = T(this.width, this.height, { type: THREE.HalfFloatType });
    this.velocity.setSize(this.renderWidth, this.renderHeight);
    if (this._interpolationEnabled) {
      if (!this.interpolator) this._makeInterpolator();
      else this.interpolator.setSize(this.renderWidth, this.renderHeight, this.width, this.height);
    }
    this.reset();
  }

  /** Drops accumulated history (call on camera cuts or mode changes). */
  reset() {
    this._historyValid = false;
    this.frameIndex = 0;
    this.velocity.reset();
    this.interpolator?.reset();
  }

  setMode(mode) {
    if (!SUPERSAMPLE_MODES.includes(mode)) throw new Error(`TemporalSupersampler: unknown mode "${mode}"`);
    if (mode !== this.mode) {
      this.mode = mode;
      this._historyValid = false;
    }
  }

  /**
   * Sub-pixel jitter (render pixels) for the next frame. "t1" with `jitter`: the Mob-SS 8-frame pattern of
   * whole 2x-grid pixel offsets (u, v in {0, 1} -> u / 2, v / 2 render pixels), so every jittered ISR frame
   * lands exactly on the 2x grid; "taa" with `taaJitter`: Halton(2, 3); otherwise 0.
   */
  nextJitter(out = this.jitterOffset) {
    if (this.mode === "t1" && this.jitter) {
      const k = this.frameIndex % 8;
      return out.set(T1_JITTER_U[k] * 0.5, T1_JITTER_V[k] * 0.5);
    }
    if (this.mode !== "taa" || !this.taaJitter) return out.set(0, 0);
    const ratio = (this.width / this.renderWidth) * (this.height / this.renderHeight);
    const phases = this.jitterPhases > 0 ? this.jitterPhases : Math.max(8, Math.ceil(8 * ratio));
    const i = (this.frameIndex % phases) + 1;
    return out.set(halton(i, 2) - 0.5, halton(i, 3) - 0.5);
  }

  /**
   * Renders `scene` from `camera` at render resolution (jittered), renders the velocity buffer, reconstructs
   * the presentation-resolution image into `output` and, when `target` is given (`null` = canvas), copies it
   * there. Returns `output.texture`.
   */
  render(scene, camera, target = undefined) {
    const r = this.renderer;
    const j = this.nextJitter();
    const prevTarget = r.getRenderTarget();
    r.setRenderTarget(this.colorTarget);
    r.clear(true, true, true);
    renderWithJitter(r, scene, camera, j.x, j.y, this.renderWidth, this.renderHeight);
    this.velocity.render(scene, camera, j.x, j.y);
    let shadow = null;
    if (this._interpolationEnabled && this.shadowFlow) shadow = this.velocity.renderShadowMask(scene, camera, j.x, j.y);
    r.setRenderTarget(prevTarget);
    return this.upscale(this.colorTarget.texture, this.velocity.texture, target, j.x, j.y, shadow);
  }

  /**
   * Reconstructs from already-rendered inputs: `color` / `velocity` at render resolution rendered with the
   * `(jitterX, jitterY)` render-pixel offset. Writes `output` (and `target` if given). Returns `output.texture`.
   */
  upscale(color, velocity, target = undefined, jitterX = 0, jitterY = 0, shadow = null) {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const jUv = this._resample.material.uniforms.uJitterUv.value.set(jitterX / this.renderWidth, jitterY / this.renderHeight);
    const mode = this.mode;
    if (mode === "bilinear") {
      const u = this._resample.material.uniforms;
      u.tSrc.value = color;
      u.uDecode.value = false;
      drawTo(r, this.output, this._resample);
    } else {
      let current = color;
      if (mode === "t1" || mode === "isr") {
        const fu = this._feature.material.uniforms;
        fu.tColor.value = color;
        fu.tVelocity.value = velocity;
        fu.uDepthScale.value = this.depthScale;
        fu.uDynamicBias.value = this.dynamicBias;
        fu.uEdgeThreshold.value = this.edgeThreshold;
        fu.uLinearInput.value = this.linearInput;
        drawTo(r, this._featureTarget, this._feature);
        const iu = this._isr.material.uniforms;
        iu.tColor.value = color;
        iu.tFeature.value = this._featureTarget.texture;
        iu.uLinearInput.value = this.linearInput;
        drawTo(r, this._isrTarget, this._isr);
        current = this._isrTarget.texture;
      }
      if (mode === "isr") {
        const u = this._resample.material.uniforms;
        u.tSrc.value = current;
        u.uDecode.value = this.linearInput;
        drawTo(r, this.output, this._resample);
      } else {
        const t1 = mode === "t1";
        const hist = t1 ? this._historyIsr : this._history;
        const next = 1 - this._hist;
        const quad = t1 ? this._t1Accum : this._taaAccum;
        const u = quad.material.uniforms;
        if (t1) {
          u.tCurrent.value = current;
          u.uAlpha.value = this.alpha;
          u.uDepthScale.value = this.depthScale;
          u.uDynamicBias.value = this.dynamicBias;
          u.uDepthReject.value = this.depthReject;
        } else {
          u.tColor.value = color;
          u.uAlpha.value = this.taaAlpha;
          u.uKernelScale.value = this.taaKernelScale;
        }
        u.tVelocity.value = velocity;
        u.tHistory.value = hist[this._hist].texture;
        u.uHasHistory.value = this._historyValid;
        u.uJitterUv.value.copy(jUv);
        u.uOutSize.value.set(hist[next].width, hist[next].height);
        drawTo(r, hist[next], quad);
        this._hist = next;
        this._historyValid = true;
        const ru = this._resample.material.uniforms;
        ru.tSrc.value = hist[next].texture;
        ru.uJitterUv.value.set(0, 0);
        ru.uDecode.value = t1 && this.linearInput;
        drawTo(r, this.output, this._resample);
      }
    }
    this.frameIndex++;
    if (this._interpolationEnabled) {
      if (!this.interpolator) this._makeInterpolator();
      this.interpolator.update(this.output.texture, velocity, shadow);
    }
    if (target !== undefined) this.blit(this.output.texture, target);
    r.setRenderTarget(prevTarget);
    return this.output.texture;
  }

  /**
   * Writes the generated frame at `delta` (0 = previous, 1 = latest output) into `target` (render target or
   * `null` = canvas). Requires `interpolation: true`.
   */
  interpolate(target, delta = 0.5) {
    if (!this.interpolator) throw new Error("TemporalSupersampler: interpolation is disabled");
    this.interpolator.interpolate(target, delta);
  }

  /** Copies `texture` into `target` (`null` = canvas), with alpha forced to 1 unless `opaque` is false. */
  blit(texture, target, opaque = true) {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const u = this._resample.material.uniforms;
    u.tSrc.value = texture;
    u.uDecode.value = false;
    u.uOpaque.value = opaque;
    u.uJitterUv.value.set(0, 0);
    drawTo(r, target, this._resample);
    u.uOpaque.value = true;
    r.setRenderTarget(prevTarget);
  }

  dispose() {
    for (const t of this._targets) t.dispose();
    this._targets.length = 0;
    for (const q of [this._feature, this._isr, this._t1Accum, this._taaAccum, this._resample]) {
      q.material.dispose();
      q.dispose();
    }
    this.lutTexture.dispose();
    this.interpolator?.dispose();
    if (this._ownsVelocity) this.velocity.dispose();
  }
}

/**
 * EffectComposer pass replacing `RenderPass`: renders the scene at `supersampler.scale` and writes the
 * reconstructed image into the composer's read buffer. With `supersampler.interpolation` enabled every other
 * `render()` presents a generated frame: odd calls render a new frame N and present interp(N-1, N); even calls
 * present N without rendering, so the scene advances once per two presented frames.
 */
export class TemporalUpscalePass extends Pass {
  constructor(scene, camera, supersampler) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.supersampler = supersampler;
    this.needsSwap = false;
    this._phase = 0;
  }

  /** True when the next `render()` presents a generated (interpolated) frame. */
  get presentsGenerated() {
    return this.supersampler.interpolation && this._phase === 0 && this.supersampler.interpolator?.frameCount >= 1;
  }

  setSize(width, height) {
    if (width !== this.supersampler.width || height !== this.supersampler.height) this.supersampler.setSize(width, height);
  }

  render(renderer, writeBuffer, readBuffer) {
    const sr = this.supersampler;
    const dst = this.renderToScreen ? null : readBuffer;
    if (!sr.interpolation) {
      sr.render(this.scene, this.camera, dst);
      return;
    }
    if (this._phase === 0) {
      sr.render(this.scene, this.camera);
      sr.interpolate(dst, 0.5);
      this._phase = 1;
    } else {
      sr.blit(sr.texture, dst);
      this._phase = 0;
    }
  }

  dispose() {
    this.supersampler.dispose();
  }
}

// Mob-SS edge (d0>0, x255) and non-edge (d0=0, x255+40) LUT bytes, zero runs encoded as (0, runLength); 13^3 x 64.
const T1_LUT_B64 =
  "KB4hKRvZXyciYS0nKScmJygkGyknYdwcJyhgIygmJykoJCQnIF8pKB7ZYyYpHyUpJyUkKSUqWyMnYN8bKiYfKikfHykZ21ooIWEzJykmJigoIR8pKFrcGyYxXyEpJiYpKSIiKCFhLyca210nKiIkKSgjIygnMVwiJ1zeGikkISkrIR4oG9lYKCJgNicpJCUoKB8iKShY2hwmNV8hKCUmKSohICghYTMnG9lbKCojIikpISMoKDReISdZ3BwoIyMqKiMdKB3WWSckXzcnKCMlKCgeIyknWNcdJzVhISgkJikqIiAoIWI0Jx/WWygpIyEpKSEjKCc1YCAnWNgeKCIlKSklHigf1VknJV43JygjJCgoHyMoJ1nVHSg0ZCEnIycoKSMhJyJhNScg1VsnKSIhKCkhIignNWMgJ1jVHyghJykoJh8oINRZJiVfNycoIiQoKCAiKCZZ1RwoNWUhKCInKCgkISciYDcoINZZJiohISgpISIpJjZlHydY0x4oICkoKCcfKCDUWCYlXzcnKCIjKCggIikmWNYbKDZlISggJygoJCAnI186KB/WVyYrIiEoKSEhKSY3Zh8nWNEeKB8rKCgpHygh01cnJV43JyghIigpHyIqJljVGyg3ZCIoHycoKCQfKCRePCgf1lUmKyMgKCkgISomOWYfJ1fPHygeLigoKx8nIdJWJyVeOCcoISEoKR8jKiZX1BwnOGQjKB4oKSgkHigkXT4nINVUJyskHygpHyAqJjpmHydWzSAoHTAoKC0fJyLRVScmXTgnKCEgKCkfJSsnVtMcJzhjIygeKCkpJB0nJF0/JyHUUycrJh4nKR8gKiY6ZR8oVcshKBwyKCkuHyci0FUoJlw4KCghICgpHiYrJ1bSHSg4YyQoHSgpKSUdJyRdQCci0lMoKygdJykeIComO2UfKFTKIigbNCgpMB8nI89UKCZcOCgoIiAoKR8nKydV0R4oN2MkKB0oKSolHSckXkAnItBSKCspHScpHiAqJjtkHyhTySMoGzYoKTEfJiPPUygnWzgoKCIgKCgfKCsnVdAeKDdjJCgdKCkqJRwnJF5AJyLPUSgrKh0nKR4hKiY8ZB8oU8gkKBs3KCkcISga2l8oIWEvJyklJSkpIxspJmDcGyUrYSMpJyYpKiIjKCFeLCcZ3GMnKh8mKSkkIikkK14iJmDfGyolHyopHyAoGdtbKCFiMicpJSYoKCEfKCda3hsmMl4iKCcmKCkiIyghYDAnGdxdKCkhJCkoIyMoJjBcIidc4BopJSEpKSIgKBrbWSghYTUmKSMmJyggIikoV90bJzZeISglJigoIyMoIWEzJxrcWygpIyIoKCMjKSczXSEnWt8aKCMiKSkjHygb21gnIWE3JigiJigoHyIqJ1faGic4YSEnJCYoKCMiKCJhMyYb2lwnKSIiKCgiISkmNl8gJ1neGygiIykpJB4pG9pXJiFgOiYoISYoKR8hKidZ1honOGYhJyMmKCgjIigiYTMmG9pdJykhIygpIiAqJTdhHydZ3BwoIiQpKCUfKRzaVyUhXzsmJyIlKCkgICkmWtQZJzdpISYiJiknJCIoImEzJhvaXiYpICMoKiIfKiU4Yx4mWNocKCElKScmICkc2VclIV88JiciJSkpICEpJ1nTGig2ayAmIiUpJyQiKCJgNSYb2l4nKCAjKCohICklOGQeJljYHCghJygnKSEoHNhWJiFePCYnIyQpKSEiKSdY0RooNmwgJiIlKickIigiYTYmG9lcJygiIigqISApJTllHSZY1h0oICooJyshKBzXVSYhXjwmJiMjKSkiJCgnV88bKDVtHyYiJCooIyIoIWE4JRrYWygoJCInKiEhKCU5ZB4mV9MeKCAsKCcuIicb1lMnIV09JSYjIikpIycoJ1bNHCc1bR8nIiQqKSMiKCBjOSUa1lkoJyciJyohISglOmQeJlbRHygfLygnMSMnG9VRJyFdPSUmIyIpKiQpKCdVyxwnNG4eJyEjKykjIicfZDokGtRYKScqIicqISEnJTtkHiZVzyAoHzEoKDQkJhrUUCghXT0lJiQhKSolKygnVckcJzNuHichIysqIyInHmY6JBnTViknLCImKiEiJyU7Yx4mU80gKB80Jyg3JSYZ004oIVw+JCUkISkqJi4nJ1TIHCczbx0oISIrKyIiJx1nOyQZ0VUqJy8jJiohIiYlPGMeJlLMICkfNicpGiMpGttgKCJhLiYpJSYpKSIbKSZg3BslLGAjKCcmKCkiJCgiXi0nGdxiJyodJSkoJCQoJStfJCZi3RopJR0pKB4iKBrcXCchYjAmKSUnKCgiHSgnXdwbJTNdIigmJigpJCUoImAvJhndXScpHyQpKCUkKCYxXCImX94aKSQfKSgfIika3VsmIWIzJSgjJygpIh4oJ1veGSU3XCIpJCYoKCQkKSJhMiUY3lsmKR8kKSgkJCgmNVwhJl7fGikiHykoICIpGd1bJSFhNSQoIigoKSMfKSZa3BklOV4hKSMmKCgkJCkiYjQkGNxcJSgeJSkpJCMpJTdeICZc3hopISAoKCAiKRndWiUhXzkkKCInKCkjICkmW9gaJjhjICgiJicnJCQpImE1JRnaXSQoHicoKSQiKSU5YR8lWdwaKSIiJycgIioZ3VolIl09JCgiJigoIx8pJVvWGyc3Zx8nIiYnJyQkKSJgNSYZ2V8jKB4nKCkjISkkOWMfJljdGikiIycmICEqGdtcJSJcQCMpIiQpKCEfKSVb1h0pNmoeJiMkJycjJCgiXzcnGtphIygdJSgpIiIpJDlkHydY3RooIiMmJSEhKhraXCUiW0MiKSMiKSggICgkWtYeKjVsHCYkIygnIiQoIl85JxvZYyMnHSMoKSEjKSQ5ZB8nWN4aJyIjJiUiIikZ2lsmI1tFISkjICkoISEoJFrVHys0bhsmJCIoJyIkKCFgOicb2WMkJx4iJykgJCgkOWQfKFjdGighJCYlJCMpGNpZJiNbRyApIx8qKCMiJyNa0h8qNHAaJyQhKCgiJScfYjomGthjJCcgIicqISQnIzpkHydY3BooISUlJSclKBbbViYjW0kfKSMfKigmJCYiWtAdKTRzGSkkHykoISYoHmU6JRfYYiQnISMmKyEkJiI8ZB4mV9sZKiEnJSYqJycT3FImIlxLHikjHispKSYlIVrOGyg0dhcqJB4pKSEmKBtpOiMU2GAlJyMlJSsiJCUhPmQdJVfaGSsiKCUmLSknEN1OJiFcTB0oIx4rKS0oJCBZyxknNHgVLCMdKiogJygZbToiENhfJSglJyUsIiQkIEBlHCNW2RcsIiolKRoiKBvbYSciXy4mKSYmKCgiGiolX94bJithJCknJSkpJCQoIWAtJhrbYicqHSUpKCUkKSUqYCQlX94bKSUcKigbIigc3V0mImAvJikmJygoIhopJmDeGyUyXCMoJiYoKCUmKCJgLyYc3V0mKRwkKSgmJSgmMFwjJWDdGykjHCkoGyIpHd1dJSJiMSUpJCcoKSEaKSZf3xskOFojKSQmKCglJSkiYDIkHN9cJCobIykoJSQpJTRbIiVi3RspIRwpKBohKhzdYCMiYzMjKSMnKSkhGSklX+EaJDtaIyoiJSkoJCQpI2A3IxvgXSMqGSMpKSQjKSU2XiIkYtwbKh8cKSgZICoa3WMiI2E2IygiJikpIhkpJF3gGyQ7XCMqISUoKCQjKiNeOiMa3l4iKBkkKiojIykmNmEiI2DbHCofHSgoGSArGd1kIyRfOiIoISUqKSIZKCNc4B0lOl8jKiEkKCcjIyokXT0kGt1gISgaJSoqIiIpJjdiIiNe2xwqIB4nJxcfKxjdZiQlXT4gKSEjKikgGCkiW+IeJjpiIiohIicnISIqJFxAJRnfYh8oGCMqKiAiKSY5ZCQjXt0aKiAcJyYWHiwY3WgkJl1CHikgICsoHRcpIlvkICc6YyAqISAnJiAhKiRbQyca4WQeKBYhKioeISklOmQlJV/fGCofGiclFR4tGN5oJCdcRRwqIB0sKBwWKiFc5SEoO2QgKyEeJyYfISokW0QnG+JnHSkUHioqHCEqJDtkJiZf4hcqHRgnJRUdLRjeZyQoXUkbKx4bLSgbFCsgXeUgKTxmIC0gHCclHyArI1xFJxzjaRwqExwqKxsgKiI9YyYmYOQXKxsWJyUVHC4X4GQjKF5NGiscGC4pHBIsHV/lHig+ZyAvHRsoJh4fKyNdRSYb5GsbKxEbKiwaHisfQWImJWHmFy0aFSgnFRwvFeNgIidgUxksGhYwKR0OLhph5hkmQmohMhoZKSYdHi0iX0UlGOhtGi4OGiouGRssHEZiJSNi6hUwGBMqKBQbMBHoXCEmYlkXLRcTMyofCjAXY+gTJEdsIjYXFyonHBwvIGJGJBLsbhgyCxspMRgYLRhLYiMgY+8TMxYRKykaIigc22AmI2AuJignJigoIhooJmHcGyUsYSQoJyYpKSUlKCJgLCYb2mImKRwkKSglJSklLF8kJWHdGykkHCkoGiIoH9xdJSNeMCYoKCcoKCEZKCVi3B0lMlwjKCYnKCgnJygiXy8mH9tfJSkbIikoJicoJTJbIyRh3B0pIhopJxkhKCHdXiQiXzIlKCcnKCggGCglZNweJDdaIiglJygnJycoIl4yJSDcXyMpGSEpKCYmKCQ2WSIkZNweKSAZKSYYICki3GEiI2AzJCgmJygoIBcnJWXcHiQ5WSIpJCcoJycmKSJdNSMh3WAiKRghKSkmJigkN1oiJGbbHykfGSgmFx8pIdtlISRfNCQoJSYpKCAXJyRk3R8lOlojKSMmKCgmJSkjWzgiIdtiIycYISopJSYoJTZdISNm2SEpHhonJhYeKiDaZyElXDYlJyUmKSggGCYjYtsiJThcJSgjJikoJiUpJFo7IiLZYyMlGSEqKSQmKCY1XiIiZNckKB4bJiYXHSog2WkiJlo4JSYlJiooIBklI2HaJCU2XSUoIyYpJyYlKSRZPCIi12QkIxohKikjJicnNl0jImLWJigfHCUlFh0rINlrIiZZOiImJiQrKB4YJSNh2yYlNl4kKCQkKSckJSklWD4jItllIiMZICopIiYnJjhdJSJj1iYpHxolJBUdKyDabSInWTsgJiUjLCkdFyUjYdwoJTdfIykkIikmIyQqJVhAIyLcZyAjFx4rKSElJyU6XScjZNckKR0XJSMWHSsi2m0jKFg8HyYlISwpHBUlJGPaKiU3XyIqIyAoJiMkKiVYQSQl3GkeIxUcKyohJSckO1wpJGXXJSocFSUiFhwrJNlsIypXPh4mJSAsKhwUJSNm1i0mN2AjKyIgKCUjJComWD8kKdprHSIVGisqISQnIz5ZKiVl1ycrGhQlIhcbKybZaSIrV0AfJiQeLCocEiYiadIuJjhgJSwgICglJCMqJ1g9JC3XbhwiFBkrKyAiKCBCVSslZdcqLBcUJiIXGCwn2mUhLFdFHyYiHC4qHA4oH23PLCU6YSguHCApJiQiKihZOyMw1XEbJBIXLCwfHykdR1ErJGbZLC4UEycpGiIpHdtgJSNhLSUpJycoKCIaKSZh2xwlLmAjKScnKSgmJigjXywlHNthJSobJCkoJiYpJS1fIyVi3BsqIxwqKRohKCHbXyUhXTEkKCgnKCggGikkYtsgJDNbIignKCgoJycoIVwwJSDbYCQqGyIpKCYoKCQyWiIkYdsfKSEbKSkbICkj2mAkIFo1IygoJygpIBopI2PaIiM1WSAoJygoKCgnKB9bMyQi2mIjKhohKSgnKCgiNVggI2LbIikgGiopGyApJdljIx9ZNiIoKCcoKSAaKSNl2SMiNlkfKCYoKCgnJygeWjUjJNhkIioaICkpJicoIjdYHyNk2SQpHxopKBogKSbYZSIgWTYiKCgnKCghGikjZtgkIjZaHygmJygoJycoH1k2IiXWZiIpGyAqKSYnKCI3WR4jZdcmKR8bKCgaICkl12UiIFg3IygnJygoIRspI2TXJCI2WyAoJicpKCcnKB9YOCEl1WYjJxwfKSkmJygjN1odI2TWKCgfHCgpGx8qJddlIyBXOCQnJycpJyAcKSJi2CUiNVwhJyYnKSgoJygfVzohJdVmJSYdHykpJSgoIzZaHSJj1iooHx0nKRsfKiXWZSIfVzkjJycnKSggHSgiYdgmIjRdIicmJyooJycnHlc6ISXVZSYmHiApKCUoKCQ2Wh0hYtYrKCAeJygbHyom12YiHlc6IScnJyopIBwoImLYJyA0XSEnJiYqKCYnKB5YPCAk2GQlJxwgKSglJygjN1ofIGHXKyggHCcoGh8qJ9hnIR5YOyAnJiYrKh8ZKCJj2CgfNl0gKSUkKyclJykeWD4gJNtkIygZHykpJSYoITpaICFi1yspHxooJhsfKirXZyIfVzofJyUmKyofGCcjZdQsHzdcIColJConJScpH1c+ICjaZSEoGB8pKCUmKCA7WCIjYtUsKh4ZJyQcHygu1GUiIVY6ICcmJiorIBgmJGjMMSA1XCAqJCUpJicnJyFWOyEv1GUgJhkfKScnJicfPVQlJWHSMCodGicjHh4nNNFiIyRTOSInJyYoKyEYJSNtwjchM1sjKiMnKCYpKCYjVDYhOstnICQbHiknKCYnHT9OJydfzjYqHBwmKRoiKR7aYSUiYSwkKScnKCgiGiomYNsdJC5eIiknJykoJyYoI18sJB3bYSQrGyQpKCYmKSUtXiIlYtscKiMcKikbISgh2mElIVsyIygoJygpIRopJGDbIiQyWyEoJygoKCgnKCFbMSQh22EkKhshKSgnKCgkMVsiJGHaISkhGyoqGyApI9ljJB9YNiIoKCcoKSAbKiJh2iUiM1ohKCcoKCkoJygfWTQjI9lkIyobICkpJygoIjRZICNh2iUpIBsqKhwfKSXXZSMeVjghKCgnKCogGyohY9kmITNaICgnKCkpJycoHVk1IiXXZiMqGyAqKScoKCE2Vx8iYtgoKSAbKiocICkn1mYjHlY4ISgoJygpIRsqImTXJyA0Wh8oJigpKScnKB1ZNiEn1GciKRwgKikmJyghOFYeIWTWKikgHCkpHSEpJ9VlIx5VOCEoKScoKSIdKSNk1CggNVkeKCYoKSknJygeWDYhKNJnIygeHyopJigoIThWHiJl1CspHx0oKh0hKSfVYyQeVjciJyknKCkhHiojYtQoIDZZHigmKCkoKCcoHlY4ISnSZiQnIB4pKSYoKCI4Vh0iZdMrKR8eJyoeIikn1GElHlc3IicoJycoISAqImDVKSA2WR4nJygpJygoJx1WOCEq02QlJiEeKSkmKSgiNlcdIWbTKykgHicrHyIpJ9RhJR5YNiEnKCcnKSEhKSFf1iogNFoeJigoKScoKSYbWDkhK9RiJSYiHikoJionIjRYHSFm0ywoIR4nKx8iKSjTYiMdWDcgJycoKSohISggYNUqHzNbHiYoJyooJykmGVk6HyvVYSUoIR8pKCcpJyE1WB4gZNQtKCIeKCseIikr1GIiG1g5HyklJyorIR4pIGLVKh41Wx4oJiYrKSYoJxlYPR4q12AkKh0gKSgnKCgfN1geIGHVLSkiHCkrHyIoLtRgIhlYOx4qIygqLCIcKSFj0ywcN1odKiUmKiglJycaVz4eK9heIy0bISgnKCYoHTlZHiJe1S0qIh0qKiEjJjPRXCMYWDofKyMpKCwkHCkiZcwwHDdZHSokKCknJycmGlU8HzHUXCIuHCQnJSomKBw6Vx8lWtMwKiIgKikaIikd22IlI2ArJCknJygoIxkpJmDbHSUtXyIoJygpKCcmKCNeLCQe22EkKhskKSgnJiklLF4jJmLaHCkjHCkoGiEoH9tjJSJbMSQoKCcoKSEaKCRf2yElMVwiKCcoKCgoJygiWjIkINthJCkaISkoJygoJS9cIiRh2iApIhspKRofKSHaZCQhWDUkKCgmKCkhGigiYNskIzJcIignKCgoKCYoIFk1IyLaYyQpGiApKCcoKCMyWyEjYNokKSEaKSkbHykj2WYjIFc4IycoJikpIRkoIWLaJSIzXCIoJigoKCcmKB9ZNiMj2GYkKRkgKiknJygiNVkhIWLZJykgGikoGx8pJNdmIx9XOCMnJyYpKSEZKCJj2CYhNFshKSYoKCgnJiggWjYiJddmIygaICopJycoIjdYICBk1ykpHxsoJxsgKSTXZSMgWDgjJycmKCkiGigjZNcmIDZaISklKCgnJyYpIVo1IibVZiMnGx8qKScnJyI5ViAgZtUpKh8bJycbICkl1mMkIVk3IycnJigpIhooI2PVJyA5WSApJSgoJigmKSJZNiIn1mQjJx0eKikmJygjOlUhIGnTKSofGyYnGyEpJdZiJSJbNiMnJyUoKSEbKCNh1igfPVcgKSQnKCUoJikiVzcjKddjIyYeHCopJScoIzlVIiBs0ikqHhomJxshKSXWYiYkXDQjJiclJykhHCgiYNcqID5WICglJyglKCcoIVc3Iy3ZYSMlHhsqKSUoJiM3VSMgcNEoKh4ZJScbISgm1GMlJlwzIiYoJicqIR4lIGDXLSE7Vh8nJignJicoJh9ZOCIx12AjIx4cKygmKiQjNFYlIHHQKSkfGSUpGyAnKNNmIydaMyEmJyYpLCEeIx5h1DAiN1cgJicoKCkmJyYdWjofNNRgIyMeGyspJiojIjRWJR9uzy0pIBklKhofJyvRaCEmVzYhJyUlKy0gHiIeYtEzIzZYISYmKCkrJCYnHVg9HTbSYCMkHhosKicqIyI1VSUgas4wKSEZJyocICYwz2UiIlc4ICkjJiotIB4iH2PONCM2VyEnJSkpKiQmJh1WPx430lwjKB0cKigoKSMhNVYkImTPMSkjGigpGiIoHNxiJSRgKyUpJicoKCMZKSdg2xwmLWAiKCcnKSgmJSgkXywkHdxhJCobJSkoJiUpJixfIyZh2xspJBwpKBohKB3cYiUjXDElKCcnKCgiGiglXtwfJTBfIignJygoJyYoI1syJB7dYSQpGyIpKCcnKCYvXiIlX9seKSIbKSgaICge3GMlIlo1JSgnJikpIhkoJF7cICQyXyIoJicoKCclKCFaNiQe3WIlKBohKSgnJyglMl4iI1/bICkhGikoGh8pH9xjJCFaOCUoJiUpKSIZJyNg3CEjM18iKCUnKCgnJSkhWzckH9xjJSkZICkoJyYoJDVdIiJg2iMpIBopJxofKR/bYyMhXDklKCUlKSgiGCciYdwhIjVeIyklJygnJiQpIV02IyDbYyQoGCApKCcmJyQ3WyIhYtkkKiAaKCYaHykf2mMjIV04JSglJSkoIxgnI2LbISI3XCIpJCgoJickKSJeNiMh22IkKBggKSgnJickOVoiIGXYJCogGiYmGiAqH9piIyJfOCUoJSUpKCMXJyRh2yEhO1shKiMnKCUnJCokXjYjIdxhIygYICooJiUnJDtZIx9o1yMrHxklJRkfKh/aYSQjYTckKCQkKSgjFygkYNwhIEFZISsiJigkJyMrJVw3JCHfYCMoGR0qKSUkKCQ8WCQfbNYiKx4XJSUZHyog2mElJWM2JCckIykoIRYoI1/dIh9GVyIrISUoIyYjKyZaOCUk4V8iKBgbKikkJCgjO1gmH3LWISwcFSUkGB8qINpiJSdlNSMmJCMpKSEWJyFf3yQgSFYhKyElJyImIyokWzglKOJeISYXGyspIyYnIzpYJyB21SArHBQkJRceKR7aZCMpZDUiJiQjKioiFiUeX+AlIEZXICoiJSglJCMqIV46JCniXiAlFRwsKiMmJSE6WSgfd9UgKxwUJCoUGiod3GogKmA5ICYiIS8tIBMmGmHhJiBFWCIqICQqKx8fLCBeQCAo4mEeJxIaLy8hIyUfPFsoHHTWIywbEicsEBYrIdlwHi1bPCAmIB8yLxsRJBhi3ywjQ1YnKh8jKy4cHC4jWUcdLd9kHiYRFTEyHyIkIDxaKRtx1CksGxAqKRoiKBvcYSUkYSwmKSYnKCgjGiknX9sbJi5hIikmJikoJSUoJF8rJBvdYSQqHCUpKCUkKSYsXyInYNsaKSQdKSgbISgb3mAmI10yJikmJigoIhsoJl3cHCYxYSIoJiYpKCYlKCNcMiUb3mAlKRwjKSgmJSgmL2AiJl7cGykjHCkoGyEoG95gJSJcNiYoJiUpKCIbKCVd3R0lM2IiKCYmKCglJCkhXDYlG99gJSkbIikoJiUoJjJgIiRd3B0pIhwpKBwgKRveXyUhXTgmKCUlKSgiGigkXt0dJDRiIiklJSgoJSMpIV43JRveYCUpGiIpKCYkKCU1YCIjXtweKSEcKSccICkb3V8kIV85JigjJCkoIxooJF/dHCQ2YCIpJCYoJyUiKSFgNyUb3mAlKRkiKSgmJCclN18iImDbHikhHCgmHCApG91fJCFhOCYpIiQpJyMZJyRg3hwjOF8iKSMmKCYlIioiYjYlG95fJSoYIiknJiQnJTleIiFi2x4qIRsnJh0gKhvcXyQhYzglKSIkKSckGSckX94bIztdISojJickJiIqI2I2JRveXSQqGCIpJyYkKCY7XSIhY9sdKiEbJiUcICob3V4kIWU4JSkhJConJRcoJV7gGiJAXCErISUnIyYiKyRhNyUa4VwjKxghKScmIyglPF0jIGbbGysgGSYlGx8rGt1eJCJnOCQpICIrJyMWKSRd4hogR1ohLB8jKCIlIC0mXzklGuVcIiwXHiooJCEqJTxcJCBr2xksHhcmJBseKxvcXyUlaTgkKCAhKyciFSkjXOQbIExZIi0eIighJR8tJl85Jh3nXCErFh0qKSIhKiQ8WyYgcNsYLBwWJiIdHiob218lJmk3IycgIionIxUoIlzjHCBLWiAsHiIoIiQgLCNiOCcg5VshKRYfKygiIikiPVsnInLbGCwcFyUlHh0rF99gIiVnOyEoHyItKSUUKB5d5hgfSl8dLR4iKicgHi0dZzslHOZcHyoSIywsICApHkJeJCBt3RYsHBgmMBUVLw/oZB0hZUccKhodNy0hCTAXXvIPGlJhIDEZHS8wFhU1G2dJIQ3yYBkzCCEwNRoXLRhNZB8aaOYTLxgULikbIigb3F8mI2EsJikmJygoIhspKF/aGiYvYSIpJiYpKCQkKCRfKiUb3mElKh4mKSgkIykmLF8iJ2HcGiklHikoHCIoGt5dJiJeMiYpJiYoKCIdKSdc3BomMWIhKCYlKSgkJCkiXTElGt9fJikeJCkoJCQoJjBgIiZd3BopJB4pKB0hKBreXCYiXTYmKSUlKCgiHSgmW9wbJjNjISglJSkoJCMpIV01JRnfXiYpHiMoKCUjKCYyYSImXNwaKSMfKSgfISka3lsmIV83JikjJCkoIh0oJlzcGiU0YyIoJCQpKCQiKSFgNiUZ314mKh0iKCgkIigmNWEiJVzcGykiHykoHyApGt1bJSBiOCYpIiQpKCIdKCVd3RolNmIiKSMkKCckISkhYjYlGd5dJiocIyknJCIoJjdhIiRd3BspIR8pJyAgKRrdWyUgZDgmKSEkKScjHSglXd4ZJTdgIikjJSgmJCEpIWQ2JRneXCYqHCMpJiUiKCY5YCIjXtwaKSEfKCchICka3FslIGU4JikgJCkmJB0oJl3fGSU5XyEpIyUnJSUhKiFlNiYZ3VsmKxwjKSYlIignOV8iI17cGioiHycmIiAqGdtbJSBmNyUqICMpJiUcKSZc4BkkPF4gKSIkJyQlICoiZTYmGN5aJSscIyklJiIoJzpfIiJf3RgqIh4nJiIfKhjcWyUgZzgkKh8iKiYlGyomWuIXI0FdICshIygjJR8sI2Q4JRfhWSQtGyIpJiUgKiY7XiIiYd4XKyEdJyYiHisY3FslIWk5JCodISsmJBkrJVnkFiJHXCEsHiEoIyQdLSViOSYW5VojLhogKigjHiwlPF4jImXfFSwfGygkJB0rGtpbJSNpOSQqHSErJiMZKyVY4xciSl0hLB0gKSIkHS0jYzgnGuNaIiwaHyonIh4sJDxcJSNn3hUrHhwnIiseKRvXWiUjZjkkKB8jKiUmHSgkWd4YI0ViHisfISokJR8rHmo0KB7aWiMpHSQpJiIhKiI/WyMmY9wXKiAiJScvHioV21cjHWFAISkeIy0mKx0rIlreDyFBaxgsHyAtLCAcLRZzNyYV11ohLBstKiohHSsdSl8bJVbhFCohKCgpHCIoG9xdJiNiLSYpJicoKCEdKShf2RomMGAiKSUmKSgjIygjXiklG99gJikgJikpIiIpJi1eIihh3BopJSApKR0iKBrdWyciXzImKSYmKCghHykoXNoaJjJiISglJSkoIyMoIl0wJhrgXiYpISQoKCMjKScwYCEnXdwaKSQhKSkgIiga3VknIV41JiklJSgoISApJ1vaGiYzYyEoJSQpKSMiKCFeMyYZ310nKSEjKCgjIigmMmEhJ1vcGikjIiooIiEoGt1YJiFgNyYpIyQpKCAhKSdc2RomNGMhKCQjKSkiICkgYDQmGd5cJykhIygoIyEoJjVhIiZb2xopIiMqKCMhKRrcVyYgYzcnKSEjKSghISknXNoaJjViIigjIykoIh8pIGM0JhrcXCcqISMoJyIgKCY3YCImXNsaKSEjKiglICkb2lgmIGQ3JykgIyknISEpJ1zbGiY2YCIoIyQoJyMfKSBlNCYa21snKiAjKCYjISgnOF8iJlzbGikiJCkoJyApG9lYJiBlNicpHyMpJiIiKSdb2xsnNl8hJyMkKCckHykgZzQmG9laJyohIyglJCEoKDhfIiZb2xopIiQpKCkgKRvYWSYfZTYmKh8jKCYjIyknWtwbJzZeICcjJCcmJR8pIGc0JhvXWScqIiMpJCUiKCg4XiImWdsaKSMkKCgqHyob11kmH2U2JiofIyklJCIqJ1ndGic4XiAnIyMnJSUfKiFnNSYa2FkmKyIjKSUlISkoOF4hJVncGSkjJCgoKh8rGtdZJR9lNyUrHiEqJSQhLCdX3xklPV4gKSEhKCUlHSsiZTcmGNpZJS0hIikmJR8rJzldISVa3hgqIiMpJywdKxvXWSUgZjgkKxwgKyUjHy0nVeAYJEJeISoeHyolJRstImQ4JhjcWSQtISApJyMdLSU7XSIlW98WKiAjKiQyHSoe0lgmIWQ4JSodISokIyIsJ1XbGiZBYSApHh8rJSYcKyBnNCce1VolKiQiKSUiHi0kO1oiKFrdGSkhJykhPyAnIcxUJyFcOCcoISUnIiosJylXzhspNGobJiMiLCkpICcZci0oJsBZJyQsKycjJSIqIz9WHy1O2B4lJTQlKRwhKBzbXCcjYi0nKSYnKCkgHikoX9gbJzFeIiklJikoIiMoI10nJh3fYCYpIiYpKSAiKSYtXCIoY9sbKSUhKSkeIigb3FkoIl8yJykmJigoHyEpKFzZGyczYCEoJSUpKSIjKCJcLiYb4F0nKSMkKCghIiknMF4iKF/bGikkIykpIiIoG9xXKCFfNScpJSUoKB8jKShb1xsnNGIhKCQjKSkiISghXjEmG95cKCglIygoISEoJjJfIihc2hsoIyUqKSUiKBzbVSchYTYnKSMjKCgfJCkoW9YcJjRiIicjIyoqISAoIGEyJhzcXCgpJSIoKCEgKCY1XyIoW9kbKCImKiknISgc2VUnIWM2JykhIygoHyUqKFzVHCc1YSInIyMpKSIfKCBjMiYd2VsoKSUiKCcgHygmNl4jKFvZHCghKCooKiApHddVJyBkNSgpICMoJx8mKihc1h0nNF8iJiMjKSkiHiggZjEmHtdaKSkmIigmISAoJzZdIyha2RwoISgqKCwfKR7VVicgZDQoKR8jKCcgJyooW9YeKTNeIiUjJCgoJB4nH2cxJiDTWikpJyIoJSIhKCg2XCMoWNkdJyIpKikvHykf0lcnIGMzKCkfIycmISkqKFrWICoxXSEkJCQoKCUfJx9oMSchz1kpKCgiKCQkIigpNVsiKVXYHycjKyopMh8pH9FXJx9hMygqICMnJSIqKilY1iEqMFwhJCUkKCgmHycfaDEmIsxZKSgqIikjJSIpKTVaISlT2R8nIysqKTMeKR/QVycfYDQnKh8iKCUjKispV9YgKTJdICQkIigoJx4oH2cyJiHMWigpKiIpJCUhKig2WiEoUdofJyMrKio1HSof0FcmHmA1JiseISklIyktKVXYHig2XiElIiApKCYcKiBmNCYezlonKiohKSUkHy0nN1kgKFDcHigjKysoOBwqIM5XJh9gNyYrHSAqJCIoLilU1x4oOV8hJiAfKycmGysgZjQmIMxbJyorICklIx0uJjhYICpQ3B4oIi0sJEIcKCbHVScgWjYoKR8iJyIkLysqVMwhKzNkICQhICwpKRwoHWsuJym9XCklMiQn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AwAO9gkADgf4AArsEwAP/wAS6BcACwIAAgT6AAZUAAINeAABJwAJFAACBW5HAAMELQAIBFwAAzE0AAI6AAIKAAReBgADYAADMQACYgADJAABLQABSwAH9wADAgADAQABBQAFHAADYAADRwADPAACLVIAAwQAAwgAAhAAAWQAAgQAA2MAAQIBQjUAAQwAARMAAh4AAzRPAQwAAT4AAxMAAhYJAAELJwUAAS5dAAECAQABGwACEwAESwABAQABYwILAAEwAAZUPgACQQACChMQAAEIAQACDzlJAgABIDEAAgIRAAECAg0AARs4LAABIkcAAQEAAgMABQoBRgABCEVZBwABAQAHsxEMAAIEAAEOAAEdAAEKAARMYyIBAAEiAAMBAAMGAAFpAAEYAAFlAwEOAAIBAAcoAAEUQ1YqAAkPAAQB7wAJF6YAAwFCAAkoAQADK6wACQIABKlTAAgOrwAEBDoAAQMACP4ADReDKQACBgYvAAlENAADbhcAAwIAAgMAAuoABBAAAgEABH4AAwIAA34ABwEAAhYAA80HBAADEAAFSQcAAix9BgAJ0goAAyMAC9oSAAMTAAgCAAMLBe0ADjbEBAAIAd0WAAMMAAv+ABI+wQAODPMACQnDBwADLAALxwIBAQABMwAIAQADBwP0AA4h3gEACd0BAAMhAAsBAAP9AAMBAAUDIAEAAQS/GQAOLs4CAAYBAAIU5gACAwAIAQAD+QACBQAMWgABAaQADBkAAhvLAQAFvAACDS0JAAoGAAIiAAHVAAQCAAgkAAEBAAIDAgAC1QACHQAFfwADYwAGogACBlYBAAoLAAIoAAHBAAQKAAgdAgADJAQAArcAAhcABTMAA7QABgkAA34AAR8AATcBAAEMBw4AAiodAAICQgADWAADGwACKwAGA64AAQEfAgACHAEACQEOuBoABmYjGAABAT0AAQwIDAABARYAAzVDIQ0AATMAAgIOAAICBQABFjEnBh89DwkPAAgCVAABGAABahoMAQAHZQElAAFxAQABAQABAQABAwADFBpZLAABNRQABwIAATYBDwACjgciAAoBAAEYT2UxAAgBAQAEvz4ABAEABAJ3AANdKQAIXQAFjhIAAgIACgKqUwAIBgwABAHrAAkqMgADmgkACEopAAMGhQEACR4ABLcqAAn+ABD/AA0CKtEAAgEABQEABU0wAAOCAAcCAAL6AAMBAgAHjAADCAABFwABUwAHBAACCAEAAuECBQADCwAFJyYAAQUvVycACAGTDgADWAQACmI2BgACYgAICwACASACyQcAAwEACANNmBQAAwMABAO2IAADJgAL9QQAAQEAAQUADAIe3wAOGOcACSdIFwADeAALQgYCBgABrgAIAwADDQ3iAA4vzQMACa0ABFIACwEAARAAAcwAAyIABs4AAgIDBwADASQABQUBAAECIcgMAAMCAAEBAAIf3QEACwEAAVUAAaAABAgACEAAAQIAAhQQAAKZAAIUAAUBAQACbgACewAGA2CcAA0mAAHZAA0nAAFkAAN0AAUSAAUNNgACqQAGBQADjAABFwABBAABVAAFDQIACPAADQUAAfkABHVEAAcCCD0ACAGEAR4AAQZUAAEBAQAHNkUiAAEfMwQAAQwBAAUaJQUNFEQ2EBAAAwEAAw4jMAABFQRXKgMAAgIABR5UAAJUMgABBgAIAms0AAE8CwIAARQABhsAASsAASJEMxAQAQAGBgABLwABGwJwNwABBgAGAQABAQADC/EACQGkAAMPSgAIAQAFxDkACQEABKpTAAgcAAW0LwAEAQAFgAADeAUACFMABaoAAwEAC8Q6AAl8AAWCAAkpUgADgwAJOsEAAwMAAQEABQEAAyYABNYBAAn/ABD/AAsBAAEBKdEAAgIACzMqAAOiAAcDAALzAAMCBwAHngADBAABBgABVwAHAQACCgAD4QQFAAMKAAUvFAABAjZbKAAJmgcAA1QLAApmCQYDAYYACAMAAgEhD7cQAAMEAAgHUIMeAAMHAAQKgCIAA1MAC7QYAAECAAEwAAgCAAMLDOYADi7PAgAILiolAAOCAAs8DgMQAAGiAAgEAAMOFdgADjPJAwAIJXBqAA1TAAGcAAQPAAhvAAEDAAONAAULAAY4AAK7AQAJeF8AAigACh9mUQAEKQAIkQEKAAEHOSIABQsABAEBSgABAUdeAAECAANDAAIVeC4AAgEABwMBAAEkAAFtAAIwAAE5AAgtAQADjxQAAi8AAgYABANDAAJGbAAHGgADRgACRjYRAAETAAQmAAM1DAABMDweAAEPAAQKAAMxDQABUUATAAESAAIFAAU/AAI9USgAAQQAAQIABYkYEQABICQAAgkAByJeMQABOAECAAETAAYaCh4MH0QvEA4BAAIBAAMBA0MAARgFYzEAAQYAB4sAAwEIVBcACNIABAErAAg0AgADhSAlAAgBIQACHQABgT8ACAwCAAQc1QAJDyIAA4lFAAgNCQADAecBAAkiAASZRAAJAgAEXaAACiUAA9oACaQyAAMCIwQACQEABNcnAAmKAAV1AAkqbgADZgADAQAFLs4AAwIAAQEABQIAAzIABMoBAAn/AA8E+wALAQABAmSPAAIIAAEBAAkaGgADygAHAgAC2gAEIQACAQAEcwADBAABAQABhwAKFwADyQsIAAMLAAVFBAACNHEQAAmfAANSAgwABgEAA2AAAQ9tEw4ABgUAAwYAAR99SwsAAwIABg0AAQlNdSEAAwYABAl4GwADYgEACnMvAwEAAVkACAgAAxcF2gEADT+4CAAIG4JhAAIBAAq1AUkADZ8ABAZaAAUPAAYCAALuAAcBAAEPcFkAAiYACmMAAVcAAgEAARUAAy8ABAgAAfQACAMPAAUEYgABBwABfQYABAIAA4VkAAITAAo9Q3wABAMACCknAANwPgAFBwAEHAABJgABDnI3AAYaAAJRQAUAAUAJBAABAwAELwADWwACAVAjAAYQAAMwEAABVj8UAAEGAAIBAAQNaAADhwACAQAITQACTT0TAAEVAAQuAAMBQwABMSosAAEDAAEDAAICAAEjAAECEgABXUoWAAMJBgAFAQEDRWUxAAMYAAWoKBQAAQ4DAAIJAAcxWi4AATMAAQIAARIABh0fHwIiShARDgYAAgEAAwEKMQABGAFlMQABFAAHZAAEA5kACcIjAAMCGQAIAggAAwEQ5AAJSQAEejwACAoFAAQW2wAJBhEAA+EHAAg0GAADArAAChgABKZBAAkIAAQg1gACAQAHEQAD7gAJHdcAAwICBgAJAQAE2iMACYoABXUACSttAANmAAMBAAUvzQADAgABAQAFAgADMwAEyQEACf4ABQEACRbpAA0FpEIAAhEAAQMACRIPAAPdAQAIAuEABBwAAgEABC0AAyoAAQEAAacABQEAAQEAAlABAAKMDwkAAwgABVEBAAEBIoUEAAnWAAMoAQAHEAADhwABLAU2AAcIAAIBGwABKZMQDwADAQAFCTgAAQg9XBsAAwEABAGWAANhAAUHAARMnhUADf4ABAEABiMAAxsAAhsAA6UABksAArECAAIBAAUBAwABAwABiQABLQAEAgADQQAFDuoABgEAAQcTAAULOAADowUAAwQAAgItWkgAAisACiQWeQAEOgADEgAEXgABkAABDAABAwAEAggAAwIAARo3AAFTAAFGCQEABwHEOgAJ9QAECAAEAgAFPgAEogADARUAAgoAARIjAAS4AAQQAAIBAAYIRRQAAUM2EAABFQAECAADWzUAAlYOAAEBAgAHBxkAAQ1mHwABPwABDgEABVMAA20lAAMZAAZTAAJUMBQBFAAEZQAEZAABFwABDgABBQABDAACDgABIQACEQABV0IVCAACCAYABxI8YzAAAxgABdUPDQABAgEAAgoAB0JhNAABEwABAQABFAAGKisQAAEVVAIXDwkAAgEABA4PAAEbAAFyOAABHAAGAzIABAPHAAlWkAADFgMACAcdAAMB0AoACUgABIsrAAgDCgAEF9oACQILAAPxAQAIRXkAAwQ9AQAJEAAEvjEACQgABB3YAAIBAAcQAAPvAAkX3gADAgIGAAkBAATaIwAJhgAFeAAJLV0AA3QAAwEABTPJAAMDAAcBAAMtAATPAQAJ/AAFAwAJKtUADQe9IAACFgABBQAJDgsAA+UBAAgB8QAEDAAHDwADuAADNwAFAQABAQACkwYAAkgOBwADBgAFWQIAAQMLkAcACdgAAxoABQwFAAOhEUcACAEABP8ACxQAAwIAAmgAA4EABhoAAQPQAAkSAQADnwEHAAQKAANNAATQAwYBAAcmEAAGZgADiAAGaQABAogACQwBAAEHAAFbAAFpAAQHAAMsAAQNAdIABgEAAR4QAAUCaAADhQAFLAACEbUKAAICAApBAAE8AAIYAAFpAAguAQADigQAAkEAAggABAhhAAIFgggABgMAAk0+DQABPgUOAAETAAQ2AANwLwACFAACFQIAAwsAA1scAAEPAAEkAAFKAAhZAANxCwABKgAHC0UUAAFANhAAARUABAQAA2Y0AAJUCwACAgAHJhYAAQhcHAABNgABDQIABVQAA2slAAMZAAUBbgACjQEBAAEBAAQFAARzAAFtAAMZAAYgAAEFEy1vChsGAAMGAAUBAAEbHHA3AAMaAAX7AAYEAAj+AA5JrwADBwALQwACDwABWzUAAR4ABgQJAAQC8AAJPW4AA0AUAAgPFwADAtMEAAksAASnLAAIAggABCHUAAkBCwAD8gAJU3kAAwQvAQAJCQAExy8ACQYABCjQAAoRAAPtAAkrxwADAwQGAAkBAATZJQAJgAAFfgAJLEQAA44AAwEABTfDAAMEAAcBAAMlAATYAQAJ+gAFBQAJOsUADQnLEQACFQABBQAJDQkAA+gBAAmPAANwAAz2AAICBwAKCAAD9AIADgP8AAp1AAEBB2ABAAEOAAETAAETAAWYAAJRAQADAQADHwABAgcAA5kAASUZAAyBMQADTAAGAQABewAEQwABQAAHpQACAUoAAw4AB4gAAUICAAEzAApXAAOXAAMRAAMCAAJGAAW3AAYBAAP+AAltAAEHAAMUAAR3AArvAAMQAAcIAAIGAAXwAAQFAAGTAANlAAQBAARFAAERAAMcAAIBAAGNAAq6AANFAAobAAXkAAQBAAEBAAIC+wAJNwAFWQAEbwAKdQADigAK/gAEAQAHCAACUKcACUwABbIADgFvAAOPAApXGwADXgQAASsABBAAAgGIAANmAAWZAAUCAAM2LQAKXgADoQAL/gAEAQAGRwACG5oABAQABDcABQEAAgE6fwABDQAEHAADBgADm0IACtcAAQEnAAsDCQAC7QUABScAB8gKAwIABh4AB51EAAUBAAIBAgAD+wAHCgAEAgACH9QABgcBAAarTAAGFQAI6gAKeQIAAoQABzYAAwECAAJFfwACAwADFgEABopeAAYDAAcC8wcACWOaAAEBAQAHGwADVjUAA1gABhMAAgUABIhfAAIBAAcBAAMDvD4ACTAAAXQAA1sACQEAAwMAAdYAASUABwEAA68AAU8ADZ0AAWIACChyAAISCScAAQ0AARYAAQsAAwsfYQABBQABTAADFwADBgABLw4AAgpkAwABHAABLwAFFg0EAAIcfAABBAABPAAG/AADAwALAfsAAwQACgMAA/wAEP8ACoZHAAImAAIKAAEBAAEXAAXeAAIGAwAFAQABFQABUAABgAABEQMAAQQAAgIAB08AAktjAQAJBesAAwUKAAkE0gADJgMACAEAAY0AAQEAAm8ACkkAA3s7AAkCyQAEAgABMgAI/wAJHwAFowABPAACAQAKbwADjQACAgAH9gAEAgACBgAEDAACK8AAAwkABfQABQgABwIAB1sAA6QABwUAAgsNAAMDAALgAARNAANNAANkAAVgAAEUAAYEVS4AAQMABC4AAwEAA8IMAAECAAj/AA5AvgACAQAGIAABCwADFQABnAkAARgAAQIABBgAAQkINAACBGozAAUBAAJSMwEAAQJyAwAGCwAECwACAucABgEAAgEAAwJVpwAGCQACAgAF9AAGAgADwgQAAjgABzIABBAAAl1RAAIPAAMxAQABAQAEhUYABgwABwPuAQAJWqUACiwAAz9lAAILJAAGFAEAARABAAN/WAACAgADAQAHAdgkAAkhpQABOQAMZ5cAChgAAg8DAwAC0gAKCwADAgaqQgAJ9AABCwANtQMAA0cACf8ACwQAA2gABFk6AQAIEJ0BAAEcAAEmAAEFAAELAAEDAAMFQmQAAQQAAUMAAwoAAwIAASsOAAIGfQIAARQAASsABQkvAQACEIsAAQIAASoABSlwAAIUCiYAAQ0AARUAAQsAAwwgYAABBgABSwADFwADBwABLg4AAgxiAwABHAABLgAFFg4FAAIZfAABBAABPAAG/gADAQALA/YAAwYADv4ADAIAA/0ACgURJwACT3MACRO9AAMHKAAKBgADAvcACgUAA6hSAAQBAAMCDO8AD/8ACxIAAUMAAWwAAQ8JAAElAAMBAgABAQABAQABYgADfAAEHYMAARkAAQIAAQsAAjUAAyAAAhIAAToAA6IABhAAAgoAARAAASEAATcAASpBAAMjAAIFAAEZAAEOAAFVAAEDAAFtAAINAAEBCgABBQABLGMAA0wCAAITAQADAgACBIAAAUUELwAFCAABDQABH0AAAileAQACAwACBQABGQABEwEBAAEZLIQABAQAATQAAgZgAANbAAMJAANEAwACDgUAA6QABQcQBwABHUUAA10AAyIAAxEAAwcAA1+HAAlGqAADEQAHVwADMjsAAzoAAgEAAgcQAAIdRgADXwADJwADZAACCzUAAwFWAAIEAAf/AAt9AAN1CQACAQMABQEmAAI3AQADngIABjUAAxgABAwAA6YABoF+AAohAANSfwACAgsABgwAAiACAAN+UAACAgADAQADBAAE6g8ACUGWAAEoAAgBAANdoAACAQAHDgACDAkNAALPAAoDAAEBAAEFBbU8AAkEAAFkAAKXAAoCKwADkkAACLYABQEAAUgABwIABe8AAQ8ACGAABEsEHAABMwAGGxIAAQMAAZ8AAy8ABVMABCwAAjQAAUwACgO4AAE/AAEEAAUfdgACHAIoAAEOAAEWAAEKAAMLN1UAAQcAAUMAAxQAAwQAATINAAIIXwMAAR8AATIABRYfAgACFHgAAQQAATkABSltAAIcByUAAQ0AARUAAQoAAw4yVAABDAABQgADFAADCgABLwcAAhBgBAABHAABLwAFFhMFAAIaeQABBQABOQAFA6UlAAEUAAEGAAERAAEGAAESAAQhnSIKAAECAAceAAE9AAFAAAFNAAIVAQAJPAABEztPJgAJ/gAQ/wANAYNLAAILAAEkAAktTAABAQABZRgAAwcABfUJAAMCAAv/AAsBAAJLrAACBgEABAEABR80AAOrAAr9AgAP/wAOBwIAAvUCAA4B/gAK/AADAwAM/wAOAwAD/AAPAv0ACvkAAwYADPUAAwkACgYAA/YEAA4C/QAK5gADGAAM6gACARQAChoAA+UACwEGAAIZ3wAKxTkAAgEACwW9AAIFOAAJAjcAAgW7AAMFAAcFAQACDewACQSwRwABBAAMCa8AA0YACQQAAQMAAQuwPAAKAgAE+QADAwAFCg8AAUMAAVJQAAsqAAPUAQAIIQAEMZwAAREAAxkACeYACgsAATQfAAGSAAEPAAgHCgkAArMBAAIxAAUIAAIBAroAAjkAAQEACBMAApwAARAAAUEABQGRAAIMAygMEAABGwABBQADAUhbAAEQAAEwAAMWAAMBAAEyAAR6AQABHwABMgAFExgAA01kFgsAAQEABQWSAAIlAAEkAAELAAETAAEGAAMEQlgAAQsAAUAAAw8AAwYAATADAAICeQACGwABMAAFDjEAAyxsAAEHAAEiAAb/AA8I7wADCAAO+AcADgj3AAksAgAEpSwABFAABQMAA6sACfQABQkBAAIBAAYIAAT1AQAJ/wAQ5QADGgAKEgAD6AUAD/4ACv0AAwEBAAtvAAOQAA7aJQAOAv0ACvwAAwMADPYAAwkADv4BAA4C/QAK/QADAgAM+QADBgAO/gEADgL9AAr8AAMDAAz/ABL/ABD/AAr8AgACAgAM/wAOAgAD/AIACwEAAgL8AAr9AgAP/wAOAgAD/AIACwEAAgL8AAkCXgABLwABcAAHCwAEMAADwwAO7w4AAgEAAjgACb8AAQUAAQMABq0AAS4AAyQACakDAAMBUwAP/wAP/wAFMAADIAABAQErGwABJwABQAACJwAEZgABBQABVAADGQACMAACGQADAUwAAjQAATUAAhYABAEAA54AAQ0AAT4ABpIAAgYDKw0QAAEbAAEGAARGWQABEAABNQADFQADBAABMQAEeQACHgABMQAFESEAA0hdGwsAAQEABRKXAAEIAAEINAkAAgkAAQMAAwNJbAABBQE3AAMHAAMDAAEjAQABAgABqwsDDwABDgAFBikAA0ZoHwMABwrnAAQKBAAIAklnAANNAAlqGAADfAEACQQ6AAMLtwAJjzcACDgAARIAAwEAAeEAAwQAAwgAAz4AAYMzAAMJAAEBAAEBAAQBAAEaDSEAASECkgAJATREAAI0TQQABgMAAxwAAgHNEQAIFAABAQABAYNkAQADAgAFAQEAAQZPhRwAAwYABA0tAQACGK0ABwEAAxoAAQYTxAABAQABBQAFOAADB29JAAQIAAgLUHYlAAMJAAQDggsAAjU6AAtQAAIRnAADAQAFCAADAdsaAA0BRK8KAAMBAAICAAIDxgACLwUABzgAAzsAAQRSKgADDAADJQABAQABewABA0sABRAABggAAQVOjBMAAwUAAhMAAhDcAAIBAAgHAAPuAAIKAAgDAAEBAAGBAAEDdwAMKAACJK4FAAEBAAenMQACJwAM/gACAQAP/wAMAQACDfEABlcAAkg7AAElAAkxAAIBaAQAA2IABggAAgJZAANsAQACMAACGgEAAwkABgEAAdoABgIAAfwAAQEAC0UBAAOYIQAIiQcAA24ABuwACRIABkAAAy8AARsAAQJQAAEMARUAAigAAwNfAQACXAADFwACJgADDwADsQACGAABAQACFQAECwADkgABCAVAAAaKAwABJxwBAAESAAEdAAICAAMTfAABFwABOgADHgADAgABBwABUwABRlUAAgIAAQUAB10AAQEUhwMDAAcVfgABBAABCTEVAQABGAABCgADBEhbAAEKATIAAxEAAwwAATMAAgEAAYUIBRwAARIABRAjAANDVSkKAAi9AAEIAAI0BQAJQm4AA0EOAAgbhQADSQITAAgFKAADBqkkAAgC1wAFJwAJ3AYAAx0ACYNXAAMaAAELAAgWNQAEhi4ACBytAAg2AAYBSQACCwAEqgACGB4AATh/AAMRAAMBAAMBAQABEEQjAAEVAAFvAAMBAgAEAlgQAAICkQEAAQEABAEAAwQAA/kAAwEABTQABCCkAAQIAAUbAAIJR2wfAAMJAAQBwQMAAiEZAAtwAAIFigAJAQAE5xcADinUAgAJ+QIAAgEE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KwANnS4AAy4HAAUmAAYCAALOCAAJi2cAAg0ACjeyEgAEBQAIZhUCAAERG1QAAgEAAgsABAcAAU0AAi9iAAEOAAP9AAUCAAmsDQADFwAELwAFBgADdAEAAwYAAn4AAmNvAAQtAAsFAAJKOw4AATsODQABEQAEOwADexkAAhcBAAEWAQADDwADPBIAAVcGFgABLwACAQAFTAADYSwAASQABA0AAhdLEAABSwsSAAEXAAQtAANcJAABGA8aAAERAAQLAAM4EQABVhQVAAErAAIEAAVMAAIFYC8AARoACHAAAnAFGgAGQgADEwACXgABQgABCQAIPgcBYUAYAAQGAAVNAAIDcTcACW9RAgABPAEAC1s2AAE6AAEnAAENAAYiAS8EKVgEFQwDAAhEAAEYBGQxAAEKAAdOAAexAAT9AAMBAAMBAAIBAAgzAALLAQALAwADiUMAATEADPMMAAkWLAADvAAJPwAFtgoACTcABKEmAAkCAATvDQAKVQADqgAJ6QEAAwIQAQAIBAADAQABzysACAmCAARyAQACAQABAQADAQABIgAD2wAJuCkAAxkFAQAIHAIAAgIExhUACEakAAQBAAMUAAUBAbYAAhgpAAMEAAU2YgADZgAKFxkAAgZDegwACfYAAwkADP4AEv8ADwj3AAoDAAE5AAKWLAAJAQNFAAJqNQABFwAJFgABY2ocAAsuAAETgjwACREAAXwAAQ4BYgABAQAIEkgAAWMDPgABAQADAQAEIgACsQABKgALGQABiwNYAAkJAAFuAAIrVwYACVECAAEkAocABgEAAw8AAr8AATABAAkCAAKUCl8ACZgAAQsAAjAdDwAInxAABFAABBsAAwEABHoAAWgBAAgBAANXajwACXAABIQAAQsADf8ABbAACAUBSQEADAH+AAoUAgACAQwIAAHUAATeAAICCAADFwAFFgABDAAGvQABCxUABREAAwQAAluOAAIBAAcEjwAEAgABaQAEgQACK1EABgIAAiEACMkAAQ0AAQcABCcAAxwAAg6tAAoCIgACoDsACgjgAAIFEgAFNAAIxwQABwQAAQIABDu/AAkCAfoAAgIADPwAAgMADAEAAv4ACgEABAP7AAoB+AACBQAHAwAE9QACBgAHEQACkQABAQACXAEADlimAQAJBuoAAQ4ADDjGAAsBAAE9AAFnAAJZAAoaAAEQAAIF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AAF3AAj9AAQBAAEBAAQWAAEhCEoWAAMcBzoBAAMKAAEJAUYAA1krAAEiAAQBAAcI9QAGBQAD3QABBgACFgAGLgABXwEBAAMDAAEDagAEFQABEQABRgADWSoAARAABOwAAQIABAQCCAABAQAEOwADwwALHQABA1oBAAMzAAJSAAQYAAECFlgAA3MBAAEDAAf/AAvwAQACAwMABwkABv4ACQEAAREAA8QACSkAAQIAA/sABAIABgEIAAEBSDkAA2YOAAl2AAMKfAACAwACCQAEVwgAA5cACQHEOgANPQABwgANVQABAQADqQAFEAAFBAEAAuoABtEAAgsgAAEDAAklAANHRwADSgMACAFUAANGTgACFgACCBQAAy8jAANvAAMiAAd5AAJDGycACgYAAwP1AAEBAAkXAAF+Sx8ABAkACaVRAAYCAANtBgABbREJAAEDAAQlAAN9FgABJgEZAAEHAAg4BwABhC8LAAEBAAIBAAVOAAIXdyIACmcAAmYbFwAGRAADHQACCQZ4AAEXAAkWAAF/TRwABAgACadPAAkF5AADAhQAEv4ACA8AAdcMCgEAAwMACQ/tAAm2SAALEgADigADYwAKB94AAg0IBAAFAQAEVQADcDgACAHXAAUoAAgBbowAAwUABxkAATl2DwACEQUTAAgPNDwAAgFWKQAJ/wAPLNMADQLmBwACCgEAAgQABwkqAAPKAgAIAcsAAQoAAygAAQEAB2eVAAECAAkTAAEnTB8KAAIBGAsrAAQOAAENKzcAA0YiAAEaAAQBAAIBAAEFAAID7wABBwAI9gMDAAQDAAQiAAETAWATAAICDQABPQkAAw8AAQcAAUQLAAJWKQABGwAEYwABaQMAAxITCQABAwAEGAAD4wAEBAAGFwABM1sABA8AAkoAAwEZAAESEFUAA20AAgEAAwUAA/oACwEAAioFQwADDIAACAYCAAMF8gACAQACCQAEWAEAA50ACQi8OwANQwABuwANfwABAgACAnwABQ4ABQUBAALsAAYEAAKgWgALAQACSAABoAAEFQAIEQABAQACP1QAAloAAg8ABAEHAAPUAAITAAc5KoIAAg8MAAUBAAREAAMCuAAKAyMAARmULAAKBAADdIYABhQAAglNDAABTScIAAEMAAQfAANdHgABETkVAAEHAAQGAAEKAAEyCAABYSYLAAEiAAhTAQABAngoAAEJAAQFAAIuOw8AATsqDQABEAAEKAADVx8AAQFAEQABDgAECQADMA4AAVEtEgABJwACAQAFUAADaC4AARgABwRzAAJvAAEZAAYzAANgAARgAAEMAAgTHgABpAInAAQJAAUBAAOjUgABAQAIrwADUAAHAQAD7gADBAEAAgsABwsDAAEwvQMADAMAAadVAAl9gQADAQAHLgADjwADQgAHAQACAd8AAhAMAgAKTAADdzsACdMABSwACVx4AAMrAAcmAAFgagIAAgMAAQgACBNANgADcAYACf8ADz/AAA0I6AUAAgUBAQABAgAHEzgAA60GAAEBAAYEzgABBgADKAAJbo4AAQMACRYAASxXCgkAAgIbDiYABA4AAQ0rNwADRiIAARoABxAAAQoAA+IAAQIABwL7AAYBAAQYAAEyAAFNFwACAR8KJwAEDgABDhw7AANLJQABHAAHigEAAnMACkoDHgACMwFgAAhFAAQyiQAFDAAEGQAE2QACAQAGA+gBAAITAApkMmkADaoBAAMITAAFDgAEAQAE8AAGBAACGac7AAoCAAJoAAGWAA1BPRYAAjgzAAUKAAUrPgABAoAKAAEBAAP+AAMBAAvlCAAIEgAF9gALCQACPMMAEBUAAjc0DwABNCEMAAEPAAQqAANYKAABAkECAAEQAAQRAAM/EwABQREYAAEyAAhSAANoHwABJgAEFAACRjcLAAE3EwoAAQ4ABCwAA2QiAAI9AAIPAAQSAANGEgABQgUYAAE2AAhYAAN0DAABJwAEAQACTEANAAE/Bg4AARMABEQAA40KAAIDBgABGgAECgADPRIAAVkFFwABMAACAgAFSwADYC4AASQABxRrAAJrAAEWAAoqAAJbAAFwAAEJAAgyGgABkQABIwAECwAICIdjAAEBAAf9AgALYgACCpEAAwEAChFPAAEDiRMACgEgAAEOAAGMRQAJGaMAAwJCAAZUAAOiAAMJAAcVAAPmAAICAgALVgADczcACd4ABSEACTiFAANCAAcrAAGuIQADBAABAQAIESEEAAPJAArfAAEBAAMfAAltkQALGAABOYIBAAIKAAEgAAYBAAEOOiAAAgJoLAAIA88AAQQAAygACW6QAAEBAAkYAAEyYAYKAAEBAh8KGQAEDgABDSw3AANGIgABGQAH4gADHQAM/gACAQAOAf4AEP8ACtsAARUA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RAACGgABbggACZVjAAECAAEEAAYxAANnAQADZgEABQ8AAiIGAAIpWUYACRJOAAIdAAF+AAMEAAIEAAJFkQABIgACAgAGFwACAk1IAANNAwAFKgACRY4AAwEABg0AAywWAAFWAAJAAAEZAAiLHwQAAU4AAQIACS9gEQABHzYKAAkBMQMbnA8FAAoBFgABE60nAQAIkWsCAAMBAAkF2xQAAgIJAAqeA0cLBgYACqETAAIdLQAFBAADblUaAAEIARUACUdgLwABAwElAAgBATgRAAFXSBYACAEAAiQAApFJAAUpAANeAAEeAAEoAAEXAAEcAAMUAAMHcR8AAQQAATsAARUAAxQAA0AAAQ8AAVUYFAABGwADDgADBwABHgABBHg4AAEYAAMcAAMOAAM/AAGVAAkFDAACRA+cAAYWAAbnAAcOAAMUHgACT28ACv8AEP4AEtgnAAsBAAIc4QAK9QADCgAIAwAD+wAOAQAD6BYADgf3AAcDAAKHAAN0AAEBAAYrAAIjNgACAQABLQABSwAECgACHwADnwADNwADARYAAgtBAAIwAAFQAAEdAAM5EAADAgACcEMBAAVIBQADkQAEIQAGDwACWgADBVkAAjgAAx4ABAIAAR8AAZkABCYAAUkBAAKUAAUhAAU8AASGAAQ8AAgZMgADLlobAAERAAMYAAMVAAR4PQADHgABBAACDFWPAAMKAAZWAASpAA4mAANwaAACAQADIAADDAAEqwAEKAABHQAC3gABBAACAQAH6wAEDgABBgAHAQEAAgMBAAOZWQACBwADFggAAQUBAAIcAAGNGwADFwAEqwACUwAJJAACBgR0AANcAAlinQAKCgADIgILAAOvAAEVAAj9AAECAA1GowADEAUACQEAAgEAAdAsAAkMAATaGQAJBQABkgADaAAJAQZmAAJDUAALLWswAjYAC2UAAhaABQAEKAADUlcaAAMUAAqJQgADNAAKVxpEIwchAAppQQACAVMABUAAA58AARAAAxAABRIAA1xvAAQiAAURAAO0ARcAAQ4AARQABQgAAy08FgACWCAAAQEAA3gAA2AAAx4AAQoACvQAAgIAAQgAChYAAukACwEaAgABN6sACu4AAxEADP4AAgEAD/8ADAUAAgjyAAr/AA8K9QAOAQAD/gAPAf4ACv8AD/gHAA45AAPGAAtcjQACBAQNAAmUAAMBZAADBgACBAAD9QAFAQACBQAGiwADOAIAAzkABsMABAIABDoAAgEAAhMFAAIU0gAGJzIAA2gAAwskAAIPAAMXAAJ7AAEBAAEXAgEAAUsBBgABQQIAB2gBAANTAAISAALtAAslJwACAm8ABCsCAAEVAAMzAAEGSQABLgABJgIDAAEbAAEKAAEoAAUFCwABI28AAzQAAgkAAu8ABAcABishAQABFHAABCwBAAECAAMIAAEBPQABBwABWkAFAAESAAEBAAEMAAMHAAECDwABljQAAxIABFMBAAGqAAIBAAkGAAF1AANdJgAIAQEABBQAAugAAg0AAw8ABeIAAQEABwHTAAEaAAECAAEPAAmoFAACAQg7AAgBAAQMAAHxAA//AAuTAANrAAoEjQACBWkACzKkBwABIQALawACAZADAAQBAANncRYAAxAACQxwTAADNwAKWRRLKgABHAAKczgAA1MABUoAA5cAAQMAAxsABSgAAydqBQADKAACGAACAwACItkABQEABR8AA2UnAARTAAICAAb9AAMCAAz+AAMBAA7/ABD/AArwAAMPAAzmAAIYAA//AAyEAAJ7AQAK/wAPB/gADgMAA/wADCgAAp06AAr/AAwCAAKMWQACAgABFQAJIwAD3AAMBQACPrIJAAn1AAQIAQAGAQACgwIABHkABi0AAr4AAxQACEgAAiMTAASCAAUEAAcktAADIwACIwADBwIAAQ0AAQEAA8UABmQAA3AABCsAAgEAA74ABAEABD4ABf4AEP8ADgwAA/MAEP8ACv8AEP8ADhEAA+4AEP8ACfcCAAEBAAIFAAkMUEYAA14ACRMVAANzDQABAVYAAg0ABAwABHgAAQEAAW0ABQESAAHYAAETAAsBjAADcgEACdEAAxsAAxIAAhUACegAAQIACP8ADwL3AAMEAwAMOcYAEAH9AAmAfwAOBrY2AAMNAAgDAAEBAAEO7AALAlYMAAORAAIKAAIVAAOMAAEBAAFdAAEBAAUIAARJLAABbgABEgACAwAGNwADxwAHAQAENQACeQABKAACJwACAwAD5gAEFwALywADMwAK/wAPBz0AA7oACv8AEP8AEv8ADBwAAgHiAAr9AAMCAAsPggACbgALBwAD+AAMnwACYAAL/gADAQAIKgACUUYAAgEAATwABgEAApgAA2YACAYAA0sAAkkBZAAJ9wAEAgUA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AANQpwAEAQAFCAADqgADTAALigADAUkrAAnHOAAOFukADgkAA/YAC/sABAQACgb5AA4xzQAN/AABAgACAQAKtgMBAANCAgAJCfYACgEAAznEAAQBAAQBAAOaAAFiAAICAApQAgwAA6ACAAr/AAoCAAMC+AAEAwAGAQABYAABmgACBAAKFgABeAADXBQACv8ACgIAAwXcAQADHAAEAQQCAAFFAXEAAkEBAAkQAAFVAANmNAAJ5wADGAALFdQAAxYACgEAA/4ACwIABP0ABgEAAwgCAAECAAHtAAEBBAADIgADAWAvAAECTAALWQABAVpLAAYXAAQEAAOqAAM5AAUDlQAEXgABBwIAAxYAAzpKJAABBjoBAAgoSAADOlUABgEAA2EABJwAAwEAAgIAA8sBMQAJAQADSV0pAAIRHwAFBgADUqIAAwQACuoBAgACEQIACeYABBkABgIAA05lEwACMwQACf4AD0wzAAN/AQAJ2QAFJgAJXHYABCwACe0AAxIAC2oAAQEAAkBTAAIBAAatUgAOAvsABAEACVQAA6sACwNHAAIHpQoABQEAA1gWAAORAAuiAAM8IQAJFQADdHYACiYABKA5AAkE+wAPlwADXAwADadRAAIGAAkDAAEB0ygACWRXAAIcKAALowECAUsNAAYBAAEBAAEUAAEBmFAABwMAAxALAAFEiRQACXZ4AAESAAgKAANYfwABFQABCQAHAwABFQItByVOPQAHDgACLTUOEQABTSQACXJaAAEMAAEnAAYlAANbDwABCQABWg0ABQsAAiAEAAItW0gABxYAAQE9AAEBGAABYy8ACbgZAAEDAAEsAAYxAANkAAIEAAFkAQAFFQACIRQAAhhYRQAJBlMAAiAAAYYABloAAgECAAEBAAGhAAc4AAIbAAFDAANpAAYoAAMpAAOqAAQEAAIrAAUHAAF8NQABHQAHDY8AAUIAAQkAARcAAQEABzxsAAIOAAFIAAsGs0YAChMABAY4A6sABwGdHAgbAAEhAApKXi4AAg4aAAhOAAEBAAFzBzQACwMBAAL0CAAJigENBQABYQABAQAIRFcqAAI2AwAIUgAEBKkACg4AAQIAAu4ABlMAAwIAAR0AAmwhAAUyAANZAUAAAgEyAAgDFwABEAAC0gIABRIAAzsAASQAAl8uAAmLAARbGQAJREcOAAJFIQAGAQACBQABFAABgGQCAAUIAAM9AAElAAEEZi0ABgEAAuUAAwEAARkACbsLAAImAAESAAYCAAJeAAODGwAHAQACOgADSF4dAAn+AAQBAAoj2AACAQIACh0AA8IgAAoGCgACIc4BAAn9AAQBAAoJywACAwEmAAkGAAOkVQAKKwgAAkt8BAAJQAQAAieUAAvaAAEBBhwCAAYHAAMBAALzBQAHBgADIwACUYUABkkAA0suAAEBAAE9AAYDAATOAAEKAAEkAAcCAAIgAAMBygACBA4ABgJhAAOcAAY4AARsAANcAAYoAARnAANLJQAJXQADCl8AAjkAAwUAAzRNAANiAAQXAAEGAASKAAIBbQAGHAAEgQADWQkACQEjAAJfTQACLgAEDwACAlkAARAAAYIABAUABIA4AARGAAYOAAISRFcAA0QACboABA01AAMDAAUXUQABAQACiAABDgAI/AABAgADAQAJO4YAAzkFAAkdAAECAAEweTcACT0ABJooAAlteAgBCwABBQEACAGRHQABAj4RAApnBz0fJwwCAAkLTAACJoEACfMAAwELAAuQBgABAWcBAA3iHQAPjHMABQcAAx8ABKQ0AAEBAAMWAAMBWSYAAkYjAAl5AASGAAYOAAM8AyUAAmMpAAkaAATVEAAJrD8AAxMACgIABP0ACkIAARUAAqgABwEAAu0AAwQAAQ0ABm4AAiYAA2kAAQEABg4AAlwAA5YACDAAAxMAAjkCgQAGCAAC0QAFJQAGEwACCzYAARRWAAFBAAYYAAJjBAACfwABAQAGFgADSAACJk0tAAn/AA8a1wACDAABAQAJLgEAAskHAAoDJQACJ64CAAn0AAQKAAvxAAQOAAkEAAP3BAAKEysAAgqxBgAJ8QADDQAMngACFgABSwAGEAACATsAAp4AARQABgwAA0MGAAE9WxEABVgAAxIBAAKUAAdFAASaAAMBHwAEAgABEQACUAADZwABBgABMAADEwADAlsAA3UABBoAAgsAAwkAA+sABi04AAN3AAMVDgAGDwACPwADSz8AAicAAx8ABhIAAaYABCgABFkmAAEbAAJkAAYHAAIDSmAAA0oACTxyAARRAAUFAAMWUQAEhwABDAAHCPIAAwMACzSUAQACMwIACSkAA9MBAwAJBQABJwABD1JxAAIBAAICAAMCbiEAAVEAARoACkVHAAE8AAE4AAo+EzFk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AAkJAAHeAAMTAAIEAAMfAAQgAAEbcjMAB1YAAwEAA6gACnEBBQABbRgDAAkKehEAASFACQAJAz0AArwDAAs7BwABO3IQAAY3AAI/AAN0AAMVAAQYAANzAAIrRQACBAAECgADMwACcgEAAk8ACE8AAhqDAAITAAQ0AAI/AANuAAMfAAQmAANXAAI0PwACDgAEDAABHgABBwACdSMAAjcABgsAAQMAAjyGAAIvAAQrAAJyAANaAAMIAAQxAAITaAACPwABAQABEgAEDgADKQACZTMAAjAABhYAAQgAAhGXAAI4AAScAAYDAANfAAQCAAOFAANhAAIYAAgCAAJtWAACOQAIPQADjgACNAAEWgADIQABIgoAA1gABAMAA98ABh0ACIMAAiAAA1wACGsAAgFyAAIiAAqJdgAM0QACARAAAh0ACBUAAuoACggABfYAC28AAUxEAQALhAADewAFCwAFPgACZk8ACRIABe0AChl2AAEVWwAM/wAJDx4AAwFQAAKBAAgDAAEWAAErAAIDuAAKA4QAAngADKYAA1gAAgEAAg0YAAIBAAFCAAJrAQACKwAGEQABWAACKW0ACuEAAx0BAAtZAAOmAAUFEgADMgsAAk43AAImAAcDAANllwAK8AAEDwALCwAD9AAGCAADPAADU0AAAigABy8AAz+QAAqXAQACZwAM/AADAwAO/wAMHwACAd8AC3INAAJ/AAuOGgACUQcAChYAAgHnAAsKAAP1AAqvAAERAAI/AApDcgEAAkgBAAkxzQAPJQADzwoACX0AA2AAAyIACI8BAAFYBAACEwAIVgACjhkAAgIACAIAAgLeAAIcAAQjAAEBVgADdgADDwADEwADAmwAAjFIAAIGAAIBAAQOAQACfFMAAiAAC2GRAAINAAQkAALBAAMQAAMKAAMFAAMoxQADCgACAwAHOAADdT8AAhIABw0AAw/TAAIRAAepAgACVAAL2SUADj0AA4M+AAokAAM+nQAKP6cAAhkAC2qVABLsEwAKCAADAfYACleoAA//ABL/ABD/AAoc4gAP/AADAwALAQAC+gQAD/8ACjTFAAMFAAupAANVAAYKAAM5DAACYUkAAgcABAEAAhECAAID5wEACX6AAA4VqgADQAAGEgADQgEAAlU/AAIWAAdbBAACBZsACtMsAA5YegADLAAGFgADSAADXCcAAh4AB1kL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AgAIwwACAgABNwABAwAFBNoBAAMgAAo4jwADOAAJBgAE9AAEBQAGKQABBQACwAADEQAGBgsAAUpJGgABQAAJWwACO2gACzwAASF0LgALAgAD/QAKBQAD+gAPpRs+AAIBAAr+AA8S4woACZAAA2cBAAIHAAMDAANrAANUFicACAFZAAOkAQAGEQADPgADTGMACgUABPoAClcABKcACgcAA4dwAAphAASdAAc1AAIFNQACiAABBwAGAgADvAACMgABDQAGAgADNQACyAAMOggAATtyEAAGEQACujQADhiUAAELRwAICQACQzkAAncAAQQAClsDAAFbRgAK/QEADkxhAAEQPAABBQAGEQACTB8AAmQNEgAJMTIAAkI7HwAJ/gADAQALTWEAAQ5BAAECAAYTAAJVDwACbQQXAAk2MwACTikfAAnzAAMMAAsTxQACJwALOQMAAsIBAAoPDgACpTIMAAn/ABB8AAEScQAIAgACAQAD+gIACgICAAJ+eQMACf4BAA/6AAEFAAkiAAMDAALaAAgTAANNAAI5ZQAJlwIdAANJAAv9AAMBAAYFAAIHeQADEEwAAx0ABggAAX0AAgIAAUMAATYABSfYAA8mqQADMAAGBAAC2xUAAwoABAEABQExAgEAAgEAAQEAAcgABgGPAQABbgACAQAJYwEAAWEAATsAClIAAUdZDQALRAEAAQGyBwAFBwADbToAAkUAAgwACE9lAAILAScAAhgABSEWAAPGAAQCAAIMAAM3RgACFUoJAAIPAAIMAAOHAANpAAECAAlgAANLNx0ABgEAARw7AAOoAAcKAAMnNQACNkQAAx8ABrUAA0oAC6wAAzQfAAoDAAP6AgAKHQAE3wACAwAHCgAD7gcAChoAA+ICAAoEAAOPbAAKQgADU2oACqoAA1UADP8AEv8ADAkAAgvrAAr/ABD+AA4HAAP4AAwJAAIN6QAK/QADAgALArEAAQRIAAgEAAIpBgACygEACwwAAtAiAAr8AAMCAAsBhwABG1wACBwAAi8EAAKqAAEFAAoKAALpCAQACf8AEP4AAgEACwUAA/oADAIAApdmAAr/ABD3AAECBgALAgAD+QMBAAkBGQACaHgFAAjJAAE2AA/8AAMDAAmvAAlQAAUNAQABAwAG7gAFowxRAA//AA3zAAEJAAIBAAQCAAY4ZAADCwADWAAGnwABUwAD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g3gABg8AA28ABIEACiYAA9UDAAoC0wACCx8ADv8ADBgAAiTEAAtHAAK4AAcbAARiAAEIcAoACnESAAI5AARCAAJSAAQTAAIOdgACARQABgJ5AAKEAAw1AAEibwABOQAJRwEAAoMABDQAAhgAAx8BAAIqYQEAAQE5AAbXCQABHgAMaD4AAVgADAIAA2CIAAMVAAY0CgADuQACCQAIDgABDuMADF8AARmGAAgMAAIHSAACkBQABgEABAFTAAEBAaMAAQUAB/MMAA99AAEqVgAMAQACj28ACgMAA3F8DwAJ/QIADgGGAAEbXQAIAwACCgADsEIACiIRAAJiZwMACf4ADwGCAAEZYwAICAACEQADyRwAChsVAAJqYwMACf4AAwEACwGkAAEIUgAIBgACDAEAAugEAAoFDgACklgCAAUDAAOJSQADKgAGGQADO4UAAyYABg8AA3QAAhFjAAQIAAa5AwADAwABHiIABwnyAAMEAAv9AAMCAA79AQAP/wAP/wAGFQAEAgAD6AAOaZYAChkABOEAAwUABokAA2YAAhAACEJQAAIyByAAAhQABQQxAAPDAAQIAAITAANtAwACBjsBAAI7AAICAAN7AAIBYwADHQAHZgsAAlEMMAAGAQABAggAA+8GAAYRAAMdJQACSFwAAgcBAAd2AAKJAAcMAARRAAJPUgAKBDcAArUABA4AAgMABBAAAm1iAAMdAAMBAAN0AAKKAAcCAASBAAEUUAEXAAkCQgACgQcAAzMAAg4ABDkAAjdMAAIUIgAHFQAC6gAMBQABInc3KgANdloAAzAACl6MAAMVAAYG9QACBAAM/wAS/AMACwMAA/wACvgGAAIBAAz/ABL3BwALBAACCPMACv0AAwIACwXBAAECNwAIAQACAgEAAqpRAAoLAwACV5gDAAn9AQACAQALAowAARlYAAgVAAIQBAACwhMCAAkFEQACiVsEAAn8AAMCAAsBiwABGloACBYAAhAEAALTAQEABQEAAwELAALGKwEABQEAA3VAAANIAAYnAAICDHEAA1gABiQAA3gAAkgIDgADBAAGtAAEJAABJwAIA/wAD/wAAwMADvwDAA//AAY5AAO4AAECAAYKAAIcAAM6SwACIzoABhAAA1cAA24ABCoAAg0AAys2AAIuOQABCAABIgACIgADZT4AAjIAAgkACFRuAAIBASUAAhYABSteAAN0AAQBAAIMAAMzQgACBlIJAAIeAAIuAAN5AANYAAcBAAN8BQACWgQfAAYBAAEjXAADfwAHCwADOU4AAk8MAQACDwAGiQADdAADAgAHeQ0AAl4PCwAGDQACXwADkwAHBwADJDcAAjc3AAIOIQAHNQACyAEABicABDMAAkdeAAtAAAJDXgADHQACCwAEUAACKmsAAw4AAxoAAwUAAuAADGMAAQVJTgAHAQADIQACYFQAAykAAgEABE0AAhdqAAIkCwAK/gAMBQABEWaCAA4wkQADPgAHAQACAfcAAgUBAAYEFQAC5gAM/wAS/AMACwIAAgL6AAr/ABD/ABL+AAwBAAIC/AAK/wAQ/wAS/wAPEe0ACv4AAwEADPEAAg4ACwkBAAL1AAwDAALdHwAKwgIAAzoABhwABOMACkMAA1AABGwABv4ACgEAB/sAAQQAD/8ADQEABAYABPkABQIAAgEAAQIAAvgAAQIAAg8AAgEGAAMCAATnAALpAAQQAAMHAA7/AAcZAAQBAAflAAISAAO7LwACAQABAQAJUKMABAoAAgIABRGIAANlAAQBAAIBAAMkSgADbhIAAhEAAggAA7YAA0EAC0KsAAINAQMACVwAA6MACzKOAAIEFRMAAhIAAgMAA6YAA1UAAQEACQMSAALEAAEmAAkyAAPNAAcBAARlAAJkAAEaAAIbAAIBqAACEgADQQIABgMAAwzfAAIOAwAHDAACYgUAAosABwkAAyhGAAIIXQACASMABgECAAIk2AAGGwADA2YAA3sACjgBAAIydgADHgACAQADNkUAA1kAAyoAByoAAtQADD0AAlBxAAcBAAM7AAJHawADEgAHYAACBZYAAgMABwMBAAL7AAyyAAIFSAAOyTYACgIBAAP8AArECgACMQAM/wAS/wAMbAACkgAL/wAQ/wAS/wAMDgACNrsACv8AEP8ADgEAA/4ADAEAAo9vAApAvQABAQEADP8ACgEAA/0AAgEACKAABFwABwMABf8AEUoAArUACg0AAQEAAvEACuUABBoACv0AAQIAD/8ADeQAAQcAAhQACgYAAfkADv8ADwb5AA7BAAM+AAsF3QADHQAK/wAPEe4ADmYAA5kACwVcAAOdAAYBAAPfAAMfAAtajQACFwALIQAD3gALGUkAAn0YBAACBAACAgADmgADYwAMvgACJhoAChUAA+oADO0AAgEMAAMFAAIoBAACzAADBQIABgMAAwfnAAMOAApcAAOiAAseSAADjAADDAAGYAAEnwAGCAADNy4AA5IACp8AAxQyAAMaAAY1RgADXQADKAAHAQAC/gAMCQACn1cACgEAA84vAAoCIAACA9sACjMCAALKAAz/ABL7BAAOBPsACv4BAA//ABL/AAxHAAK3AQAK/wAQ/wAOAQAD/gAMFgACVZMACwEAAf4ADbgAAT4AAQkABgQAAwEAAk0BAASsAA//AAcBAAH+AA3XAAEoAA//AA0pAAUBAAHVAAXZAAImAAkBAAT7AAIDAAqGAAELAAJuAAr8AAEDAA7/AA/6BQAS/gEACvkABAEEAAn7BAAOAv0ADgoAA+wKAAsbAAPjAAr/AA8xzgAODQAD8gALASgAA9YACvQAAwsAC6pTAAICAAsLAAP0AAsTCwAC2wQBAAn/AA8G9gADAwAKEAAD7wALD+QAAgELAAMBAAb/AA8G9wADAwAKjwADcAALAiwAA9EAChgABOcABgEAAwMPAAPsAAMBAAb3AAMEAAQEAAYtSwADgAADBwAG/gADAQAL+wQADgoAA/UADAMAA/wACq8MAAJEAAz/ABL9AgAOAv0ACv8AEP4AAgEAD/8ADAMAAvsBAAqiUgACDAAMzAACMwAMSgACpwAEDQAGASsAAnMZAANHAAv+AQAKuQADRgALbgACBYwACzMAA8wACv4AD71BAA53AAMgaAAJATMDAAICxwAHCQABFbMpAAICAQACAgADAQAElxEAAQNJCAABAQAGDXMWAAJMAQACHAAGAgABvQADPwAHKQACXQADYgADFwAEMAADcwwAAUABAAIPAAQMAAJDMgACWQADJQAIewACIy0AAjQABG8AAngABxcAB0RxAANJAAIBAAQSAAJOAAMQVwACOAAHPTIAA3QAAh0AB/MLAAMBAAo4fgADSQAOlWoACgMABPwACuUAAxoAC1BmAANBAAIJAAdCAANYQgACIwAHMAAEzAACAgAHAgACH98ADKo+AAUWAAvBAQACPQAEAQADRwACSAABNwABNgAHqQADVgAM+gUAEfAKAAIFAAjRAAILAAEbAAEIAAftAAMSAAz/AA4IAAP0AwALigACagEKAAEBAAdVAAOqAAyfYAANBAAD5BQAAgMACAsAAgQAAb8AATEABwQAAhvhAAwClAAFaQALgT8AAj4ACwEAAX8AAX4AB5RoAAIDAAsdmAACSgADAQAIdgAChwABAgAIEQACLQABiTgACoNYAQACIwAKCpcJAAEWOwMACAMAARMAAqNGAAoBBQACRrMACv8ADynWAA4DAAP2BgAKAgEAA/0ACv4AAwEABycAA6IaAAIXBQAJAVUAA4EpAAYDAAMwAANQegAKjmwAAgQAC2yTABLiGAACBQAHAQEAA/4ACgjaAAIcAAsD0wACKQAMUwACqAIAAgIACPEAAg0BAAr9AQACAgALYo8AAg0AAwEABwEAA9sDAAIfAAclAAOETAACCwAEAQAClQADaQALC5cAAk4BAAINAAcHAAN6VAACKgALUooAAiMAB5QAA2sADKIEAAFIAAMQAAMBAAMYAAOnAgACPgALSAFpAAFMAAdUAAIFpgAMXwgAAQwAA4sAC7cHAAJBAAsFAAF9AAF8AAcEAAIF9gAMCBsAAQoAA9IAC7UgAAIqAAsKAAGtAAFIAAcMAAPzAAwH2gABGgADBQAL2CIAAgUAC/oBAgABAwAHtwADSAALFKA5AAETAA/7BAAO+wQABgsAA4s7AAIvAAcGAASvAANKAAYBAANLAQACsQABAQAFAQAHiXQACnUtGgEAATcAAQwACB9lMAABPQ0ACioMAAKKPwAKDwEAAmWKAAr/AAsCAAODegAOCAAE9wAGAgAD8QAEDQAK/wALBQADNcUAEv0CAAYBAAMZAATkAAr+AQAOaZUAAgEACwEAA/4ADP4AAgEAC6YAA1kAC3hKAAI8AAtCAAN8PwACAgAHKwADQZMACo8AA3AAC05jAAI8AAMSAAdYAANxAQACNgAHBwADkjwAAioAB44AA3EADCMAAqkAAzMACAEAAqsAA1MAC6kDAAJSAAeLAAN0AAwEAALAAAM6AAgCAAKqAANTAAueAAEUAAFNAAd7AAIBhAAOAcMAAzsAC6sAA1MAC44AASwAAUUAB2UAA5oADDYAApwAAywAC6sDAAJRAAvFBQMAATIAB4wAA3IADJ0AAk0AAxUAAwEAB6oNAAJHAAgBAAK1NBQAAQEAB/8AEPsABgQAAwEAAwEAA9MJAAIiAAv2BgMACVxJAAJJAAERAAgCAXsAAkwGLwAJXAADdgAELAACAQAH1wABJwAFBwADnQQAAVcACAYAA2OVABECAAH8AAYGAAIBYwAElQAKlQACagAIKwADbkYAByAABnYAAoEAAQYAAwEAAjUAA7AACBoABv8ACxcAA2eBABKrVAAGBQADQAAEuwAK6xQADi/QABL/AAvwAAQPAAqUAANrAAtvjgACAwALbQADkgAL/wAP+QADBQALYJoAAwUACj0AA205AAIcAAcVAASxAAI5AAf7AAMEAAz5AAIGAA+qBAACUQALnAJfAAECAAck2wAP+gEAAwQACgEAAv0AAwEACRgAAY4AAVkACT7BAA/5BAADAgAKDAAC7gADBgAJFAABkAABWwAJeoUAD/oEAAEBAAweAAKqAAM3AAkIAAGXAAFgAAnnGAAP/gEAEeUBAAIZAAkCAAF1AAGIAAn8AwAPYwAGnAADFQADAgADoQADRgAHAQADrgABTwAFPwABCAABhCUAAg8ACz9QAAIwPwAFCg8AA0oAA149AAIBAQABAQMBEAABOAADbkUACv8ACxUAA+gCAAoBAAOxAANMAQAK+QAEBQAGAQADNgACyAAITgADqgcADgMAAk8AAa0ABjkAA8UAD/8ACwcAA2WTABJfoAAKAwAE/AAKrwADUAAHEwADgmoACicAAywAA6sAB/4AAgEAEPoAAwUACzLNAA4KAAP1AAsJAAT2AAr1AAMKAAtSgAACKwIACkwAA3gcAAIfAAdIAAMBswACBAAHpQADWgALH4wAAQJSAAseAAOOEQACQwAHGQADVWgAAigAB/8ACwUABOIAARUDAAtZAAN5IQACCwADAQAFWwADogACAQAGawEAApQADFwAAqMACz0BAAK/AQAMBgAD+QAJ/gADAQAMtgACSQALawADkgIADAEAAQEAAf0ACf8AEP0AAwIACmwAA5ADABD+AAk4bwADWAAKCYUAA3EACgUAA4hyAAoBAAENAAJgkQAJ/AIAAgEACxHcAAIBEQAKEQAD3w8ACgEAAxrkAAqBfgAKMAAEewADVAAGIgAEFQACnC0ABicABwXSAAYDAAMBAAL7AAieAANhAA4BAAMCAAH8AAYTAAPqAAQCAAr/AA9xjQASXaIAClMABKwAClUAA6oAB/cABAQAAgQABwsAB/QAB/0ACAIACv4AAwEAC3COAA5vAAOQAAt3AAQgAAJoAAf0AAMLAAsM8gACAQALCwAD9AALCAAE9wAK4QADHgALBfUAAgQBAAoZAAPkAQACAQALP8AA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CgEIAAJxgQQABScAA2BDAAI1AAcuAAIZB54AAhADAAYTAANYAQEAAXgBAAIBGAACQwABCQABCwMAAgsOAAElXgoABvkABAYACxsAA+MACjMAA70PAA//AAZRAAOtAAssAASSAANBAAYYAANYAAM0OAADIwACmQADCwADAQEAAVoABEMAA7UABgcABCMAA0tmAAIhAAEDAAIHAAUIYAADlwAHMwADtAADFgEAAwIAAgMAA5EAA2kBAAqAAANcBB0ACB5dAAOBAwAGCgADOQADT20ACgFJAAKXDgACDwAHJk0AAjxQAAcCAAIFAAOIYwADDQACCgAENQACOk4AAhggAAd8AAKCAAyHAAERUwsIAAkCTgACfwAEMAACEAAEHgACSVoAAgMrAAYOdwACeQAM7QACEQABAQAJNAUAAsUABAEABg0aAAIPxQADBAAGJGkAAQFxAAcBAAQmAAE0YQABQgAJXgADcwAELgACHgADYwUAAgNAAAIEMwAGxx4AAQMXAAsdAwAB1AsAC4IAA10ABCAABlIABKoAAgMBAAZKtAACAQAM/wAS7RIACwIAA/0ACvMBAAIKAAz/ABL/AAxIAAKCNAAK/gADAQAM/wAS/QIADgP8AAqGdwADAgAGRQAEugAKMQADoQYAAwQAAhETAAIZAAMTVgADewABAQAEMQADggAETAAGJgACAQABhAADVAAGGgADlAADFw8AAysAAj8AAwYABAoAAa8AAQIAAgcAA8cABDEABgwABJQAA18ABgUAA0EAAgVBYQADEgACSwADKgAEXwABHwABCwACOAADqxIAAgQAAgYACFV6AAMGHAACDgAFIXoAA2QABwkAAzhRAAIBSwEAAiAAAhQAA6gAA0QABwIAA2JcAAIsDwMACAlRAAOlAAcBAAMgQQACPl4AAwEAAgUAA6cAA1MAC6QAA1MAAQcACAZOAAOqAAsEGQACvgABFwACDQAGDgAD5wkABgIAA01UAAI7IQAHBAACXQkAApMBAAIBAAMDAAMjNwACNlYAAgEWAAMCAAN6AAKDAAxsAAJCTgIACkcAAnJGAAMBAActAAJbdgADAQAHdwACiAAM+AACBwALAQQAAukRAAsMAAIe1AADAQAHawABA5IADAoAASZ/AU4ACQICAAKTLwADOQACDgADBwADTWgAAgIzAAYFdQAChQAM7QACDAYADtItAA4B/gAKAdkAAiUADP8AEv0CAAsCAAIC+gAK/gEAAgEADP8AEv0CAAsBAAIC+wAKj3AACgEABP4ACi4AA5wBAAc0AAICAAM6GwAFpwAIvQAEQgAGAwACFgEHAAPeAAYBAANCAANpUwAGIwADAQADBAUAAdMAB/oEAAsEAAT7AAoXAAdgAASHAA19AAGBAAb/AA8a5AADAQAKcgADjQALAhgAA+QACvEAAw4ACxLtAA4VAAPqAAsBEgACAesABgEAA9cAAycACyzLAAIIAAsnAAPYAAsQeAACbQABBQACBQAGxwADOAALDx0AAtAAAQIACSMAA9wADHQAAoAAAQQAAgcAA08AAnUAAzIJAAoB+gACAQMACkUIAAKyAAsXPQACDJcAAwkAB4IAAhdlAAYSAAR/AAIBbAALQAACJpUAAwQABjBIAANgAAMnAAcxAALOAAz7AAIBAgALAQAC9gkACwsAAgnrAAtZAAEKnAAMGwABIGsdPAAKGQACc0cAAywAAgYABAMAAkxzAAIEMgAHQQACvgAM5QADGgAO6hUAD/8ACootAAJIAAz/ABL9AgALCgACCewABhYAA3cAA0koAQABAQAILgACAs4AAgEAAwIAAwEAA/QCBgALCwABVJ8ACgGKAQACcwALwwQAAjgAC6MAAREAAUsACzoAA8UACQG4AARFAApyMgADWgADAQAFHQMAA2V7AAkGOgsAAgGzAAkC4AAEHQAGBAADOIsAAzkACRa3AAMGLAALRgADuAAHBgACtDYAAg4ACgFMrwADAwACAQAEAQACLiEAAq8ACwFLAAOtAAIGAAQ+AAK8AAMFAAoBBIYAA2QAAhEAAwIWAAMfAALGAAMCAAhdAAN9AAImAAf+AAsmAANheAAKCwADZwADjAALXQADAaEACpsAA2MCAAYIAAOJEwADPAACHwADGQADVgADbgADIgAH5QADARkACpEAA24AC41VAAYdAAMbAANjAAOAAAMBAAcBAAPwAQwACY4DAAJfDwAKRWwAA0gAAgYAAwsAB31TAAIkAAswrAACIgAHzBUAAh0CAAvfAAMgAAoBAAPeHwACAQAM/wAK7QkAAgkADPwAAwMADvUKAA//AArpCwACCwALAvYAAwcACgEAA/MMAA//AAopJQABHIUAAw8ABRIAAQZmAAJ6AAMIAAcDFQACqj0ADmeWAAIBAAeWDAEAAlkAAQIACDxoGgACQQAKBgADao8ACgIABP0ACv8ADxzjAA4DAAP1CAAKAQAE/gAK6AADFwAHGAADf2YAAgIABwYAAhFUAAONBwAGAwACBUAAAwS0AAqQAANvAAthOgACAWAAAgIABxEAA+4ADAEAA/0ABwMAAnRDAAJFAAtSiwACHwADAgAL/gALARsAAiu4AAqVAANqAAtqhwACAgADCwADAQADYwADmgADAQAHUQADDaEACpUAA2oAC3UpAAJSAAMPAAczAAO8AAMQAAc3AANTdAACAQAHkQMAAmoAC22AAAYSAAMGAAMRAAOnAANAAAgBAAKDAAFHAAEzAAeCHwACXgALAt8ABh0AAwMAB5AmAAJGAAgBAAIMfhAAAWQAB5ACAAJsAAtPdQADKwACEAADDQADJgADXEcAAigADMAAAj4AB3kCAAJZKwAKOmoAA08AAgwAAxAAAwIAA3BSAAIsAAzGAAI5AAdxGQACUiMACh+aAANBAAIFAAMBAAMRAAOATwACHgAKAQABygACNAAH9gkADg7jAAMOAAozAAPHBgAP/wAKcgMBAAFOMQABAggABzRYFgABJDkACgEAA5tiAQAKAQACWaAAAwUABv8ACwwAA3R/AA4KAAIEAAHxAAYFAAO5AARBAAr/AAsWAAM5sAAKCAAH9gAHAgADAQAE/AAKqlQAAgEABx4AA2J+AAoUAAIBDgADngMAAzoAAjQAAgGiAAMfCQAKc0gAAkQAC2GcAAYDAAgaAALlAAsyXgADZgACCQAHhRIAAmgAC1JpAAI9AAMHAAdWAANvBQACNAAHWwQAA6AACo4AA3EAC3sFAAJhAAMdAAdWAANwAgACNwAHOgADfg4AAjoABysAA9QACxECAAK1AAM3AAurAANUAAt9AAFFAAE9AAc/AAPAAAsBAQACxwADNgALqwADVAALewABRwABPAAHPwADwAAP7QADEQALqwADVAALkgABJgABRwAHDgAD8QAMAQACwgADPQALqwADUwALoAABEAABTgAHLwAD0AAMBwcAAR4AA9MABwEAA6oDAAJQAAs4AAFqAAFdAAMaAANmPQACQAEABgEAAQEAAR5uAAIsRgAGBwADQwADbkYABgIAAQMABWGZAAkBPyMAARM7LgABARIOAAIBAAEDAAEPVhsBK0QAAwwABjYrAAEhRTYAAQIABBcAAhINDgADfgADPgAG+AACBwAIFAADmlEADioAAjEAAaQABhkAAgFpAAR8AAr+AQAKJQADBMUAAxAABhwAB5lKAAYTAAcB6wAGBgADiVEAAh4ABxUAA1mPAAIDAAcLAAQhAAK+AAQUAAIRAAMIAAPnAAv/AA/wDwAO9wADCAAHAQAD+AAEAQACBQAEMwADywAP9gADCQAOcVwAAjIACAIAA8cAAjYAB3tfAAMlAAoovQADCBMACgIAAmxbAAI3AAgQAAOrAAJEAAQBAAJyWgACMgAMmwACXwADBgAHAkYAAnQKAAI5AAgGAwABEpQAAlAAB6FVAAIJAAzfAAEDAwADGgAIGAACmwADTAAIAQACGwABeAABawAHeR0AAmkADIsAAQFYAAMbAAhAAAKAAAM/AAt5AAFLAAE7AAQBAAKGCgABAmwADIsAAQFZAAMbAAhKAAJ6AAM7AAt5AAFLAAE7AAc8JAABBJsADIsAAlkAAxsACEUAAn0AAz0AC3kAAUsAATsAAysAAQoAAVkrAAJFAAUBAAEOAAEGATpJAAIuOQAFCg4AA0YAA1lGAAIBAAIECgIPAAERAANmagAGPAADoAADEwADEQADBQADzRUAAgEXAApKAAIQXUgABhoAAgJVAASHAAMHAAIDAAP8AAsCAAPIMwAHAQAGQwADV2UABhkAAgpUAASHAAMBAAaQbwAKPAADCJ0AAx4ABhgABBYAAnxVAAYlAAQGAAPUAAYFAANYAAOjAAdCAARvAAJOAAcLAAf0AAcDAAf8AAv/AA8B/gAOOAADxwAQ/wAKH6wAAgEzAAv4AAMGAA7XKAAP/wAHUwACBQEAAqMCAAumAAJPBAYADXNYAAI0AAuBVQACKQAHAV8AAl1CAAuQAAJHJwALLwgAAWFEAAIiAAgEBgABUoQAAiAAB5RlAAIGAAzDAAEJMwAMAgACqAADVQAJCAABpgABCAABSQAH/wAPMM8ADgQAA8MAAzgABwQAAQIAAZAAAWkACc0yAA//ABLyCAACBgAJaQABBgABkAAJs0wAD/4AEuoUAAIBAAlPAAEKAAGmAAUOAAOhHgACMQAHAgADNnkAAhg2AAYBAAM8AAOGOwACAQAHHgADTpIABikAAQEAAVNBAAJBAAxnAAJDVQACAQADGQADAgAD3wABBQAHAQAFdogABgEAA/cAAwQDAAYDAAPEAQADNwAKTAADYFMABhkAAgtTAASHAAYBAAONbwACAQAHKwADQ28AAyEABhkAAwEDAAKAYQAGKAAHAdUACmNOAAJOAAtRawACQgAHAQADcAADjgAHUAAHrgAL/wAPinUADlsAA4QgAAgHAAEBAATUAAEBIgAHTpEAAyAAC/kAAwYADvEOAA//AAoqAAPVAAvDIAACARsADv8AEP4AAgEABwleAAJeOgALnwACWQcACzEHAAFcRQACJwAIFAMAAVNxAAIkAAeXAANoAAylAAELTgAPsxIAAjsAC12DAAIfAAeZAANmAA4N8QALQgADVD8AAigCAAICAANEAANmAAE7AAEYAAfDAAIzCQAMFQAC6QALFAADzhwAAwEAAgMAB50BXAACAQAG8gMAAQMAAQMAAwQAB8EAATcCBgAKHQADvSMAAwEAAgEAAwEAAwEI9AACAQAG+gUADhXXAAIBEgAKFgAD1RQACiUAA31cAAY0AAEMAAFoUwACAgIABh4AAQIAASNOAAIwPgAGEgADOCkGAAFKOgACAQADDwABCwABATsAAkhbAAEIAAQHAANDAAMDkAACIQIABmI6AANjAAoBAAMO8AAGEgACAQEABOsABgEAA3YpAAJdAAMBAAMiAANIXAACOQAHCwADVSsAAm0HAAYZAAfcCQAKakEAAlQABwEAA1JqAAJCAAtvAAOPAAeAAAd/AQAK+wACBAALAfYIAA4JAAOyRAAPtgABBUQACAEAAQEAAf4AC1kAA6YADjvEAA//AAr/AA9rggADEwAO/wAMAQAD/gAK6AsAAgsACwnsAAIBCQALAQAC/gAMPQACRX0ACpYJAAJgAAyaAAEHQB4ACgI2AAKDIgACIwAIGAACUn8AAhYAB+gAAxcADCwAAVZ9AAtEAANXQAACIwIAAi0AAwIAA3EBAAJeAAcUAAJHJX4AC8oAAQ0CJgAKCAADlWIABhgACOYACqoABFQAC1IAAR4AAZAACigAA4VSAAYBAAMwAAR8UQAFNgADxwMAChIAA1aFAAMTAAp5AAMYbgAGIAABAQABxAADBBYABkYAA7IHAAodAANeeQADCgAKggADCnIABjoAAQEAAbsAAwEIAAqMAANxAAMCAAd6IAACYwEAAgEAByAAA98AD3gLAAJ7AQACLwADdAADWwAHGAADO0sAAi8xAApwAAOOAAEBAAUXAAM6AANhAgACLxsABo4AA3AABxIAAwaOAAJYAQAGAgADKAADzgcABkIAB7gFAArQLQACAgALaZUAAgEAD/8AE/8AB8AgAAEeAQALAv0AEt8fAAsTAAMlAALHAAf1AAMCCAAK9QYAAwMADqUFAAJVAAwtAALSAAfIHAACHAALG84AAgQSAAsFAAL6AAxwAAJvIAAK3gADIAAM+QACBgAMBQAC+gAPR7gACr4AA0EADOEAAh4ACzUAA5guAAIFAAcHAAPuAwACBwAHAQACAf0ADFgAAZ8IAAgJAAIZAAOXRwAGnAAEBAADUAACDgAH1gAEKAAL5gABAwABFgAKKQADhFIABgEAAyIABKsxAAn/AAskAAIBCLcAAxsABgcAA1kAA0tUAAYhAAEEAAbZAAYCAAP9AA8C/AADAQAKlQADCmAACgYAAwL3AAqUAANrAAccAAEBAAFJZQACNQALYBoAAoUABxwAB8kHAAISAAMCAAOKAANrAAQJAAIKAAEDAAE/UQACMTEACnAAA48ABw0AA0gAA2oeAAIiAQAGjgADcAALKVsAAjhCAApwAAOOAAcTAAcb0gAK+wQADnOMAA4rAAPUAAv+AA//AA/UKwAONAADywAL/QAEAQACAQAH/wAPhXcAAQEAAQIACusAAxQACxkABC0AArkAB51QAAITAAzwAAELBAAMQAACmQADJgAIqQACIQEAAjMAB7YMAAI9AAzhAAIdAQALHgAC2gADBwALwTIAAgwAB7VGAAIEAAysAAIeNQALGQACpEMADkuzAA7/AAzRAAEmCAAIAgACNQADtxAABg4ABCoAAgFPAAJ3AAcPAATwAAuVAAEEAAFmAAoyAANzWgAGAQADAwAE+QIABREAA5gAA1YAB0QAAhV7KgADAQAGBAADSgADhCwAAgEAAwUAAwsABLYAAhofAAIKAAOxAANEAAcFAAIBD8sAAh8ABwEAA0IEAAKuAAMJAAcOYwACAYQAAgYCAAbpEgACAwAHAQAEugADRAAKUQADaEYABggAAQEABvYACtQAAysADG0AApIADFcAAqgABwcABAIAAuAVAArtBgACCwAHJQAEiQACUQAMXgACoQAHHQAEOgADoQACCAAEBwADfAACfAAM2gACIgIACgEjAALbAAxCAAIWpwAK8g0ADmGFAAEZAAw9CAACb0sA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B/0AAgEABilhYQADEwEACB4GfQADUgACCwACAQAEAQADB6gAAk4ADNIAAiwABh8kqwABEAEACiUXmQADJgACAwACBAAICKEAAlIADMsAAjQABgF+dgADCgAJGlRrAAMeAAIIAAIBAAQCAQACXFgAAkYACFkAAgGJAAIbAAeHagAEDQAID2R/AAMBAAIMAAe0AAMODwACLQAHDVoAAgGMAAIKAAeCZgACAQABFgAJZYAAAwUAAhMAB2E8AAIyAAMuAAQGAAIBmwACA1QAAgYAB4NnAAIDAAESAAlbdAADHAACEwAHUEQAAlEAAxkABAYAA6EAAgFSAAIFAAMCAAOKSwABAQABJwAIAwABQXsAA0EACgIBBAABM8UABwMAA1EAAhGZAApdOQABCDwgAAIDAgAEAwABAYgAAihKAAsoAAEFh0gCAAoFAAJSmwADDQAFAz8QAAEYQDIAAhMPAAIBAAEGAAEVXA0BJkkAAwoABjcpAAEiRTcAAQEABBgAAhQMAgADhAADQQAG3wAEHAACBAADRwADtwAEAQAGBAADZgADdiAACmMABJwACo9wAAosAANZcwADCAAGJAAERwAClAAHDwAHJskABg4AA/EACy4AAgYBEQADugAGBgAD5wADAQAEEQAC+AEAAgUABAEACvcABAgACRYB5wADAQAGzwADFgADBxQACwEAA/4ABwEAASoBAQABgwABTwAJMQABuwADEwANAQABgAACfgAIQAADjQACMgAEZQAHmgALhAADegAPngACYQAM7AACEwAE9wAHCAALjQADcgAOAZ0AAmEADIAAAn8ABCAAAgYBAAPZAAoBpQADWQAOblkAAjcADNsAAiMABDYAAsMFAAMBAApmjwADCgAOZl4AAjsADNMAAiwABAIAAr8+AA5vjQAGAwAHAQADeUkAAj0ABAEAAwEAAgLyAAIJAAQBEQABL3UAAiApAAgEAALmAAIBFAAFCwIABAwAAlxWAAI1AAUIAAJLAAJLYAACAQAIVwABKk4AAxoVAAQWAAJaAAECOEcAAg8ACDkAASxSRwABAQAJVgACBG4AAzYABQcQBAABFFhHAAIbFQAEFgACXw8AAS9LAAIBAAcTJwABKlVFAQAICQAFrgADRwACAwADpwADAjAAAiMAAykAA1UtAANUAAYVAANAAANfSwAGHAADTAAElwAGLgAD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wwAKWAADVwQAAggGAAI3BwACAQADJksAA4YAAgQCAAbOMAAOQ7wADxsAAqc8AAoMOAACN4IAAgEABAEJAAIBAAL0AAsDlQACZgAMHwAClAgAAkQACAcAAtQGAAIeAAekAANZAQAIFQABR1oAAgRFAAphAAN7IgAKKQADXncACnZmAAIiAAkrAAEFtQACGgAMZAACmgAM0AEAAS0BAAqQAANvAAtcWgACSQALZQADghgACq8AA0wEAAr/AA/+AAMBAAsvAAPQAAvFAAMlFQAK2AACASYAC44PAAJiAQAO/wAPHeIAClMABKwACjNpAANkAA/sAAITAAimAANYAAIBAAeVAARqAApOYwADTgAPogACXQAIcAADbwACHwAHWlEAAhFDAApGZwADUQAOAXsAAoIACGoAA2QAAjEAB113AAIoAwALrAABAQABUQALLgACuQIAAhYACFQAAit1AAIKAAenVQACBAAM5QADGgALFwAC4QADBwAI3AACBQkAAhYABgF+cAACDwALKtQBABFDtgACBQAHWwMBAAEHlwACAgAH/QEAAgEACyHeAA4cAAPiAAsXTwACOl8ACuAWAAEJAAsCA/sADy0AAllzAAIGAAUHAALjAAIBEQACAgAHalMAA0IACBUAAUdaAAECAAFHAAo/MQACUD8ACAsAAT9QAANmAApgTAACRAABDgAHGQACfgACSQABHgAKThQAAYMAARoACn04AAELMwoAAQIABAcAAh1tAAJtAAyiAAJdAAEBAAYDAAIGNAACwgANUQABrQEACiIGAALWAAyWAAENXAAMCAAC9QIADvINAAr3CAAOZoQAARUADDYBAALBCAAKBgAE6QACEAAH6AIAAhUACx/dAAIDAAsCAAP9AAwBAAL9AAMBAAeNCAACaQALRY0AAREIFAAKAQADwQADPQAIAgACAQIAAvsAB2NRAAJKAQAKGXUAARUAAVsACxYAAnwwAAI8AAgcBgACCgAC0wAHMnAAAl0ADNAAAQYdDAALOQACqgADHQAIAQEAAQ8AAQYAAegAB2R9AAIfAAz/ABL/AA9RqwIAAQEABx1HEAABQTUEAAERAAUPAAJXJAABMUEBAAECAAg6AAJsRRMACkwAAhecAAovBwACK50ACzwFAAEGuAAO2SYAD/8ACvENAAMBAAoN5AADDQAKDwEAAuEPAAsMAAPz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";
