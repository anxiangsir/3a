// Online SH radiance cache for WebGL2 path tracing (TODO G3), traced with `GpuSceneBVH`.
//
// G3 — H. Yu, M. Własiuk, M. Chwesiuk, J. Park, R. Chmielewski, P. Dębski, K. Rembelska, N. Kang, "Locality-aware
// Training for Online Radiance Caching in Path Tracing on Mobile Platforms" (MobileRC), Computer Graphics Forum 45(4),
// EGSR 2026, https://doi.org/10.1111/cgf.70537 . Representation from S. Fridovich-Keil, A. Yu, M. Tancik, Q. Chen,
// B. Recht, A. Kanazawa, "Plenoxels: Radiance Fields without Neural Networks", CVPR 2022,
// https://doi.org/10.1109/CVPR52688.2022.00542 .
//
// A plenoxel grid stores K = 9 SH coefficients per colour channel at every voxel vertex; the cached outgoing
// radiance is L(x, w) = sum_i a_i(x) sum_k w_ik SH_k(w) (Eq. 1, trilinear a_i). Each frame sparse training paths
// (extended past the render termination by a training suffix, NRC-style, ending in the cache) produce samples
// (hit position, outgoing direction, target radiance). Locality-aware training: every sample maps to the one voxel
// its hit lies in; the 8 vertices of that voxel track at most H_max = 16 samples (hit-count cap); a weight-anchored
// backward pass then loops over each vertex's tracked samples (Algorithm 3, no atomics). The DC term follows the
// Diffuse-EMA rule w_1,t = a w_1,t-1 + (1 - a) mean(L_n) / SH_1 (Eq. 4, a = 0.99); the higher-order terms minimise
// the L2 loss with w_1 fixed (Eq. 5) using RMSProp. Rendering terminates paths into the cache at the secondary hit.
//
// WebGL2 reductions: dense grid instead of the sparse occupied-vertex allocation; the per-vertex sample tracking that
// MobileRC builds with an atomic hit counter is built by scattering points into H_max hashed slots per vertex with a
// random-priority depth test (a uniform random subset of at most H_max contributing samples, like the capped
// counter); the inference sample-grouping pass (a memory-coalescing optimisation only) is not needed.
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { GPU_SCENE_BVH_GLSL } from "./GpuSceneBVH.js";

const MAX_LIGHTS = 4;
const SH_COUNT = 9;
const H_MAX = 16;
const VERTS_PER_ROW = 64; // vertices per coefficient-texture row (texture width = 64 * 9 texels)

/**
 * GLSL (ES 3.0) cache query. Uniforms come from `RadianceCacheSH.uniforms`.
 * `vec3 rcQuery(vec3 p, vec3 w)` = cached outgoing radiance at world position `p` toward unit direction `w`
 * (clamped at 0); `vec3 rcQueryRaw(p, w)` is the unclamped linear prediction used for training.
 */
export const RADIANCE_CACHE_SH_GLSL = /* glsl */ `
uniform sampler2D rcCoeffs;
uniform vec3 rcOrigin;
uniform vec3 rcCell;
uniform vec3 rcVerts; // vertex counts per axis (voxels + 1)

void rcSH(vec3 d, out float sh[9]) {
  sh[0] = 0.282095;
  sh[1] = 0.488603 * d.y;
  sh[2] = 0.488603 * d.z;
  sh[3] = 0.488603 * d.x;
  sh[4] = 1.092548 * d.x * d.y;
  sh[5] = 1.092548 * d.y * d.z;
  sh[6] = 0.315392 * (3.0 * d.z * d.z - 1.0);
  sh[7] = 1.092548 * d.x * d.z;
  sh[8] = 0.546274 * (d.x * d.x - d.y * d.y);
}
ivec2 rcCoeffTexel(int v, int k) { return ivec2((v % ${VERTS_PER_ROW}) * 9 + k, v / ${VERTS_PER_ROW}); }
vec3 rcQueryRaw(vec3 p, vec3 w) {
  ivec3 nv = ivec3(rcVerts + 0.5);
  vec3 g = clamp((p - rcOrigin) / rcCell, vec3(0.0), vec3(nv - 1) - 1e-3);
  ivec3 base = ivec3(floor(g));
  vec3 f = g - vec3(base);
  float sh[9];
  rcSH(w, sh);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    ivec3 off = ivec3(i, i >> 1, i >> 2) & 1;
    ivec3 c = min(base + off, nv - 1);
    vec3 t = mix(1.0 - f, f, vec3(off));
    float a = t.x * t.y * t.z;
    int v = c.x + nv.x * (c.y + nv.y * c.z);
    vec3 l = vec3(0.0);
    for (int k = 0; k < 9; k++) l += texelFetch(rcCoeffs, rcCoeffTexel(v, k), 0).rgb * sh[k];
    sum += a * l;
  }
  return sum;
}
vec3 rcQuery(vec3 p, vec3 w) { return max(rcQueryRaw(p, w), vec3(0.0)); }
`;

const QUAD_VERT = "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }";

// Shared path-tracing helpers: PCG random numbers, cosine sampling, next-event estimation for point lights.
const PT_COMMON = /* glsl */ `
uniform vec3 uLightPos[${MAX_LIGHTS}];
uniform vec3 uLightColor[${MAX_LIGHTS}];
uniform int uLightCount;
uniform vec3 uSky;
uniform uint uSeed;
uniform mat4 uCamWorld;
uniform mat4 uInvProj;
uint rcState;
uint rcPcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float rcRand() { rcState = rcPcg(rcState); return float(rcState) * (1.0 / 4294967296.0); }
vec3 rcCosine(vec3 n) {
  float u1 = rcRand(), u2 = rcRand();
  float r = sqrt(u1), ph = 6.28318530718 * u2;
  vec3 t = normalize(abs(n.x) > 0.9 ? cross(n, vec3(0.0, 1.0, 0.0)) : cross(n, vec3(1.0, 0.0, 0.0)));
  vec3 b = cross(n, t);
  return normalize(t * (r * cos(ph)) + b * (r * sin(ph)) + n * sqrt(max(0.0, 1.0 - u1)));
}
// Irradiance from the point lights at a hit (shadow-tested); outgoing diffuse radiance = albedo / pi * this.
vec3 rcDirect(SceneHit h) {
  vec3 e = vec3(0.0);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uLightCount) break;
    vec3 toL = uLightPos[i] - h.position;
    float d2 = max(dot(toL, toL), 1e-4);
    float ndl = dot(h.normal, toL);
    if (ndl <= 0.0) continue;
    if (!sceneVisible(h.position, h.faceNormal, uLightPos[i])) continue;
    e += uLightColor[i] * ndl * inversesqrt(d2) / d2;
  }
  return e;
}
`;

const TRAIN_FRAG = /* glsl */ `
precision highp float; precision highp int; precision highp usampler2D; precision highp sampler2D;
${GPU_SCENE_BVH_GLSL}
${RADIANCE_CACHE_SH_GLSL}
${PT_COMMON}
uniform vec2 uPathGrid;
uniform float uSelfTraining;
layout(location = 0) out vec4 oPos;      // hit position, 1 = valid sample
layout(location = 1) out vec4 oDir;      // outgoing direction (toward the previous path vertex)
layout(location = 2) out vec4 oTarget;   // path-traced target radiance
layout(location = 3) out vec4 oResidual; // prediction - target
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  int pathsH = int(uPathGrid.y + 0.5);
  int vertexIndex = c.y / pathsH;
  ivec2 path = ivec2(c.x, c.y % pathsH);
  // Same seed for every vertex of a path: each fragment replays the path and accumulates from its own vertex on.
  rcState = rcPcg(uint(path.x) * 1973u + uint(path.y) * 9277u + uSeed * 26699u);
  vec2 ndc = ((vec2(path) + vec2(rcRand(), rcRand())) / uPathGrid) * 2.0 - 1.0;
  vec3 ro, rd;
  ndcToCameraRay(ndc, uCamWorld, uInvProj, ro, rd);
  rd = normalize(rd);
  vec3 L = vec3(0.0), T = vec3(1.0), pos = vec3(0.0), dir = vec3(0.0);
  bool valid = false;
  for (int j = 0; j <= TRAIN_DEPTH; j++) {
    SceneHit h;
    if (!sceneTrace(ro, rd, h)) { if (valid) L += T * uSky; break; }
    if (h.frontFace < 0.0) break; // inside geometry: no radiance
    if (j == vertexIndex) { valid = true; pos = h.position; dir = -rd; }
    if (valid) {
      // Training suffix ends in the cache (self-training, infinite bounces).
      if (j == TRAIN_DEPTH) { if (j > vertexIndex) L += T * rcQuery(h.position, -rd) * uSelfTraining; break; }
      L += T * (h.emissive + h.albedo * rcDirect(h) * 0.31830988618);
      T *= h.albedo;
    }
    ro = h.position + h.faceNormal * SCENE_RAY_EPSILON;
    rd = rcCosine(h.normal);
  }
  oPos = vec4(pos, valid ? 1.0 : 0.0);
  oDir = vec4(dir, 0.0);
  oTarget = vec4(L, 0.0);
  oResidual = vec4(valid ? rcQueryRaw(pos, dir) - L : vec3(0.0), 0.0);
}
`;

// Sample tracking: every sample is scattered (as a point) to the 8 vertices of the voxel containing its hit, into
// one of H_MAX hashed slots; the depth test keeps the lowest random priority per slot.
const TRACK_VERT = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D uSamplePos;
uniform vec3 rcOrigin;
uniform vec3 rcCell;
uniform vec3 rcVerts;
uniform vec2 uSlotSize;
uniform uint uSeed;
flat out float vSample;
uint hash(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
void main() {
  int id = gl_VertexID;
  int s = id / 8, corner = id % 8;
  int sw = textureSize(uSamplePos, 0).x;
  vec4 p = texelFetch(uSamplePos, ivec2(s % sw, s / sw), 0);
  gl_PointSize = 1.0;
  vSample = float(s + 1);
  if (p.w < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  ivec3 nv = ivec3(rcVerts + 0.5);
  ivec3 voxel = ivec3(floor(clamp((p.xyz - rcOrigin) / rcCell, vec3(0.0), vec3(nv - 1) - 1e-3)));
  ivec3 vc = min(voxel + (ivec3(corner, corner >> 1, corner >> 2) & 1), nv - 1);
  int v = vc.x + nv.x * (vc.y + nv.y * vc.z);
  uint h = hash(uint(s) * 31u + uSeed * 7919u + uint(v) * 104729u);
  int slot = int(h % ${H_MAX}u);
  vec2 texel = vec2(float((v % ${VERTS_PER_ROW}) * ${H_MAX} + slot), float(v / ${VERTS_PER_ROW})) + 0.5;
  float depth = float(hash(h) >> 8) / 16777216.0;
  gl_Position = vec4(texel / uSlotSize * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
}
`;

const TRACK_FRAG = /* glsl */ `
precision highp float;
flat in float vSample;
layout(location = 0) out vec4 oSlot;
void main() { oSlot = vec4(vSample, 0.0, 0.0, 1.0); }
`;

// Weight-anchored backward pass: one fragment per (vertex, SH coefficient), looping over the vertex's tracked samples.
const UPDATE_FRAG = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D uCoeffPrev;
uniform sampler2D uRmsPrev;
uniform sampler2D uSlots;
uniform sampler2D uSamplePos;
uniform sampler2D uSampleDir;
uniform sampler2D uSampleTarget;
uniform sampler2D uSampleResidual;
uniform vec3 rcOrigin;
uniform vec3 rcCell;
uniform vec3 rcVerts;
uniform float uEmaAlpha;
uniform float uLearningRate;
uniform float uRmsDecay;
uniform float uHMax;
uniform float uDiffuseEma;
layout(location = 0) out vec4 oCoeff;
layout(location = 1) out vec4 oRms;
float shBasis(vec3 d, int k) {
  if (k == 0) return 0.282095;
  if (k == 1) return 0.488603 * d.y;
  if (k == 2) return 0.488603 * d.z;
  if (k == 3) return 0.488603 * d.x;
  if (k == 4) return 1.092548 * d.x * d.y;
  if (k == 5) return 1.092548 * d.y * d.z;
  if (k == 6) return 0.315392 * (3.0 * d.z * d.z - 1.0);
  if (k == 7) return 1.092548 * d.x * d.z;
  return 0.546274 * (d.x * d.x - d.y * d.y);
}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 coeff = texelFetch(uCoeffPrev, px, 0);
  vec4 rms = texelFetch(uRmsPrev, px, 0);
  oCoeff = coeff;
  oRms = rms;
  ivec3 nv = ivec3(rcVerts + 0.5);
  int k = px.x % 9;
  int v = px.x / 9 + px.y * ${VERTS_PER_ROW};
  if (v >= nv.x * nv.y * nv.z) return;
  vec3 vc = vec3(v % nv.x, (v / nv.x) % nv.y, v / (nv.x * nv.y));
  int sw = textureSize(uSamplePos, 0).x;
  vec3 targetSum = vec3(0.0), grad = vec3(0.0);
  float count = 0.0;
  for (int i = 0; i < ${H_MAX}; i++) {
    if (float(i) >= uHMax) break;
    int s = int(texelFetch(uSlots, ivec2((v % ${VERTS_PER_ROW}) * ${H_MAX} + i, v / ${VERTS_PER_ROW}), 0).r + 0.5) - 1;
    if (s < 0) continue;
    ivec2 st = ivec2(s % sw, s / sw);
    vec3 p = texelFetch(uSamplePos, st, 0).xyz;
    vec3 d = abs((p - rcOrigin) / rcCell - vc);
    if (max(d.x, max(d.y, d.z)) >= 1.0) continue;
    float a = (1.0 - d.x) * (1.0 - d.y) * (1.0 - d.z);
    count += 1.0;
    if (k == 0) targetSum += texelFetch(uSampleTarget, st, 0).rgb;
    grad += texelFetch(uSampleResidual, st, 0).rgb * a * shBasis(texelFetch(uSampleDir, st, 0).xyz, k);
  }
  if (count == 0.0) return;
  if (k == 0 && uDiffuseEma > 0.5) {
    // Diffuse-EMA (Eq. 4); a vertex seen for the first time is initialised from its samples.
    vec3 target = targetSum / count / 0.282095;
    oCoeff = vec4(coeff.a > 0.5 ? mix(target, coeff.rgb, uEmaAlpha) : target, 1.0);
  } else {
    // Residual SH terms (Eq. 5; every term in the "full learning" ablation): L2 loss gradient, RMSProp step.
    vec3 g = grad / count;
    vec3 r = mix(g * g, rms.rgb, uRmsDecay);
    oRms = vec4(r, 1.0);
    oCoeff = vec4(coeff.rgb - uLearningRate * g / (sqrt(r) + 1e-6), k == 0 ? 1.0 : coeff.a);
  }
}
`;

const RENDER_FRAG = /* glsl */ `
precision highp float; precision highp int; precision highp usampler2D; precision highp sampler2D;
${GPU_SCENE_BVH_GLSL}
${RADIANCE_CACHE_SH_GLSL}
${PT_COMMON}
uniform sampler2D uAccum;
uniform float uFrame;
uniform vec2 uSize;
uniform int uMaxBounces;
uniform int uCacheBounce; // path vertex at which the cache terminates the path (-1 = no cache)
layout(location = 0) out vec4 oColor;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  rcState = rcPcg(uint(c.x) * 1973u + uint(c.y) * 9277u + uSeed * 26699u);
  vec2 ndc = ((vec2(c) + vec2(rcRand(), rcRand())) / uSize) * 2.0 - 1.0;
  vec3 ro, rd;
  ndcToCameraRay(ndc, uCamWorld, uInvProj, ro, rd);
  rd = normalize(rd);
  vec3 L = vec3(0.0), T = vec3(1.0);
  for (int b = 0; b < 16; b++) {
    if (b >= uMaxBounces) break;
    SceneHit h;
    if (!sceneTrace(ro, rd, h)) { L += T * uSky; break; }
    if (h.frontFace < 0.0) break;
    if (b == uCacheBounce) { L += T * rcQuery(h.position, -rd); break; }
    L += T * (h.emissive + h.albedo * rcDirect(h) * 0.31830988618);
    T *= h.albedo;
    ro = h.position + h.faceNormal * SCENE_RAY_EPSILON;
    rd = rcCosine(h.normal);
  }
  vec4 prev = texelFetch(uAccum, c, 0);
  oColor = vec4(uFrame > 0.0 ? mix(prev.rgb, L, 1.0 / (uFrame + 1.0)) : L, 1.0);
}
`;

const _p = new THREE.Vector3();
const _size = new THREE.Vector3();
const _clearColor = new THREE.Color();

/**
 * MobileRC radiance cache: a dense plenoxel grid of order-2 SH radiance trained online from path-traced samples,
 * plus a small progressive path tracer that terminates into the cache at the secondary hit.
 *
 * ```js
 * const rc = new RadianceCacheSH({ tracer, lights: [pointLight], resolution: 32 });
 * rc.setSize(width, height);
 * // per frame
 * rc.train(renderer, camera);
 * const texture = rc.render(renderer, camera, { useCache: true }); // progressive HDR radiance
 * ```
 * `lights` are point lights (`THREE.PointLight` or `{ position, color, intensity }`); at most 4 visible lights are
 * traced with next-event estimation (a one-time console warning reports extra lights), plus emissive surfaces.
 */
export class RadianceCacheSH {
  constructor({
    tracer,
    bounds = null,
    resolution = 32,
    lights = [],
    sky = new THREE.Color(0, 0, 0),
    trainingPaths = [48, 32],
    trainingDepth = 4,
    selfTraining = true,
    hMax = H_MAX,
    emaAlpha = 0.99,
    diffuseEma = true,
    learningRate = 0.004,
    rmsDecay = 0.95,
    maxBounces = 6,
    cacheBounce = 1,
    rng = Math.random,
  } = {}) {
    if (!tracer) throw new Error("RadianceCacheSH: a built GpuSceneBVH `tracer` is required");
    this.tracer = tracer;
    this.rng = rng;
    this.lights = lights;
    this.sky = sky.clone();
    this.maxBounces = maxBounces;
    this.cacheBounce = cacheBounce;
    this.trainingDepth = trainingDepth;
    this.selfTraining = selfTraining;
    this.hMax = Math.min(H_MAX, hMax);
    this.emaAlpha = emaAlpha;
    this.diffuseEma = diffuseEma; // false = "full learning" ablation (DC trained by RMSProp like the other terms)
    this.learningRate = learningRate;
    this.rmsDecay = rmsDecay;

    // Grid over the scene bounds: `resolution` voxels along the longest axis, cubic voxels.
    const box = (bounds || tracer.bounds).clone().expandByScalar(1e-3);
    box.getSize(_size);
    const cell = Math.max(_size.x, _size.y, _size.z) / resolution;
    this.voxels = [Math.max(1, Math.ceil(_size.x / cell)), Math.max(1, Math.ceil(_size.y / cell)), Math.max(1, Math.ceil(_size.z / cell))];
    this.vertexCounts = this.voxels.map((n) => n + 1);
    this.vertexCount = this.vertexCounts[0] * this.vertexCounts[1] * this.vertexCounts[2];
    this.cellSize = cell;
    const rows = Math.ceil(this.vertexCount / VERTS_PER_ROW);

    const floatRT = (w, h, opts = {}) =>
      new THREE.WebGLRenderTarget(w, h, {
        type: THREE.FloatType,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: false,
        generateMipmaps: false,
        ...opts,
      });
    // Coefficients (rgb = SH weight per channel, a = occupied on the DC texel) + RMSProp state, ping-pong.
    this._coeff = [0, 1].map(() => floatRT(VERTS_PER_ROW * SH_COUNT, rows, { count: 2 }));
    this._cur = 0;
    this.pathGrid = trainingPaths.slice();
    const sampleH = trainingPaths[1] * trainingDepth;
    this.sampleCount = trainingPaths[0] * sampleH;
    this._samples = floatRT(trainingPaths[0], sampleH, { count: 4 });
    this._slots = floatRT(VERTS_PER_ROW * H_MAX, rows, { depthBuffer: true });

    this.uniforms = {
      rcCoeffs: { value: this._coeff[0].textures[0] },
      rcOrigin: { value: box.min.clone() },
      rcCell: { value: new THREE.Vector3(cell, cell, cell) },
      rcVerts: { value: new THREE.Vector3(...this.vertexCounts) },
    };
    this._lightPos = Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3());
    this._lightColor = Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3());
    const ptUniforms = () => ({
      uLightPos: { value: this._lightPos },
      uLightColor: { value: this._lightColor },
      uLightCount: { value: 0 },
      uSky: { value: this.sky },
      uSeed: { value: 0 },
      uCamWorld: { value: new THREE.Matrix4() },
      uInvProj: { value: new THREE.Matrix4() },
    });
    this.trainMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      defines: { TRAIN_DEPTH: trainingDepth },
      uniforms: { ...tracer.uniforms, ...this.uniforms, ...ptUniforms(), uPathGrid: { value: new THREE.Vector2(...trainingPaths) }, uSelfTraining: { value: 1 } },
      vertexShader: QUAD_VERT,
      fragmentShader: TRAIN_FRAG,
    });
    this.updateMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        ...this.uniforms,
        uCoeffPrev: { value: null },
        uRmsPrev: { value: null },
        uSlots: { value: this._slots.texture },
        uSamplePos: { value: this._samples.textures[0] },
        uSampleDir: { value: this._samples.textures[1] },
        uSampleTarget: { value: this._samples.textures[2] },
        uSampleResidual: { value: this._samples.textures[3] },
        uEmaAlpha: { value: emaAlpha },
        uLearningRate: { value: learningRate },
        uRmsDecay: { value: rmsDecay },
        uHMax: { value: this.hMax },
        uDiffuseEma: { value: 1 },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: UPDATE_FRAG,
    });
    this.renderMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        ...tracer.uniforms,
        ...this.uniforms,
        ...ptUniforms(),
        uAccum: { value: null },
        uFrame: { value: 0 },
        uSize: { value: new THREE.Vector2(1, 1) },
        uMaxBounces: { value: maxBounces },
        uCacheBounce: { value: cacheBounce },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: RENDER_FRAG,
    });
    // Sample-tracking points: 8 per sample (one per voxel corner), positions come from gl_VertexID.
    const trackGeometry = new THREE.BufferGeometry();
    trackGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.sampleCount * 8 * 3), 3));
    this.trackMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        ...this.uniforms,
        uSamplePos: { value: this._samples.textures[0] },
        uSlotSize: { value: new THREE.Vector2(this._slots.width, this._slots.height) },
        uSeed: { value: 0 },
      },
      vertexShader: TRACK_VERT,
      fragmentShader: TRACK_FRAG,
      depthTest: true,
      depthWrite: true,
    });
    this._trackPoints = new THREE.Points(trackGeometry, this.trackMaterial);
    this._trackPoints.frustumCulled = false;
    this._trackScene = new THREE.Scene();
    this._trackScene.add(this._trackPoints);
    this._trackCamera = new THREE.Camera();
    this._quad = new FullScreenQuad(this.trainMaterial);
    this._accum = null;
    this.frame = 0;
    this.trainSteps = 0;
    this.stats = { samples: this.sampleCount, trainMs: 0, renderMs: 0 };
    this._clearedCoeffs = false;
  }

  /** GPU bytes of the cache (coefficients + RMSProp state, ping-pong), training buffers and accumulation targets. */
  get memoryBytes() {
    const coeff = this._coeff[0].width * this._coeff[0].height * 16 * 2 * 2;
    const samples = this.sampleCount * 16 * 4;
    const slots = this._slots.width * this._slots.height * (16 + 4);
    const accum = this._accum ? this._accum[0].width * this._accum[0].height * 16 * 2 : 0;
    return { cache: coeff, training: samples + slots, accumulation: accum, total: coeff + samples + slots + accum };
  }

  /** Sizes the progressive render targets (render resolution). Resets accumulation. */
  setSize(width, height) {
    if (this._accum && this._accum[0].width === width && this._accum[0].height === height) return;
    this._accum?.forEach((rt) => rt.dispose());
    this._accum = [0, 1].map(
      () => new THREE.WebGLRenderTarget(width, height, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false }),
    );
    this.renderMaterial.uniforms.uSize.value.set(width, height);
    this.frame = 0;
  }

  /** Restarts progressive accumulation (call after camera / light / scene changes). */
  resetAccumulation() {
    this.frame = 0;
  }

  /** Clears the cache (all vertices unoccupied, coefficients and optimiser state zero). */
  resetCache(renderer) {
    const prev = renderer.getRenderTarget();
    const prevColor = renderer.getClearColor(_clearColor);
    const prevAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    for (const rt of this._coeff) {
      renderer.setRenderTarget(rt);
      renderer.clear(true, false, false);
    }
    renderer.setRenderTarget(prev);
    renderer.setClearColor(prevColor, prevAlpha);
    this.trainSteps = 0;
    this._clearedCoeffs = true;
  }

  /**
   * One online training step: trace the sparse training paths from `camera`, track at most H_max samples per
   * vertex and run the weight-anchored Diffuse-EMA / RMSProp update.
   */
  train(renderer, camera) {
    const t0 = performance.now();
    if (!this._clearedCoeffs) this.resetCache(renderer);
    this._syncFrame(camera, this.trainMaterial.uniforms);
    this.trainMaterial.uniforms.uSelfTraining.value = this.selfTraining ? 1 : 0;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevColor = renderer.getClearColor(_clearColor);
    const prevAlpha = renderer.getClearAlpha();
    renderer.autoClear = false;
    // 1. Training paths -> samples (+ residuals against the current cache).
    this._quad.material = this.trainMaterial;
    renderer.setRenderTarget(this._samples);
    this._quad.render(renderer);
    // 2. Sample tracking (hashed H_max slots per vertex, random-priority depth test).
    this.trackMaterial.uniforms.uSeed.value = this.trainMaterial.uniforms.uSeed.value;
    renderer.setRenderTarget(this._slots);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(this._trackScene, this._trackCamera);
    // 3. Weight-anchored update into the other ping-pong buffer.
    const src = this._coeff[this._cur], dst = this._coeff[1 - this._cur];
    const u = this.updateMaterial.uniforms;
    u.uCoeffPrev.value = src.textures[0];
    u.uRmsPrev.value = src.textures[1];
    u.uEmaAlpha.value = this.emaAlpha;
    u.uLearningRate.value = this.learningRate;
    u.uRmsDecay.value = this.rmsDecay;
    u.uHMax.value = this.hMax;
    u.uDiffuseEma.value = this.diffuseEma ? 1 : 0;
    this._quad.material = this.updateMaterial;
    renderer.setRenderTarget(dst);
    this._quad.render(renderer);
    this._cur = 1 - this._cur;
    this.uniforms.rcCoeffs.value = dst.textures[0];
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevColor, prevAlpha);
    renderer.autoClear = prevAutoClear;
    this.trainSteps++;
    this.stats.trainMs = performance.now() - t0;
    return this.stats;
  }

  /**
   * Renders one path-traced sample per pixel and accumulates it progressively. `useCache` terminates paths into
   * the cache at path vertex `cacheBounce` (1 = the secondary hit); otherwise paths run `maxBounces` vertices with
   * next-event estimation. Returns the accumulated HDR radiance texture.
   */
  render(renderer, camera, { useCache = true, accumulate = true } = {}) {
    const t0 = performance.now();
    if (!this._accum) throw new Error("RadianceCacheSH.render: call setSize(width, height) first");
    if (!this._clearedCoeffs) this.resetCache(renderer);
    if (!accumulate) this.frame = 0;
    const u = this.renderMaterial.uniforms;
    this._syncFrame(camera, u);
    u.uMaxBounces.value = this.maxBounces;
    u.uCacheBounce.value = useCache ? this.cacheBounce : -1;
    u.uFrame.value = this.frame;
    u.uAccum.value = this._accum[0].texture;
    const prevTarget = renderer.getRenderTarget();
    this._quad.material = this.renderMaterial;
    renderer.setRenderTarget(this._accum[1]);
    this._quad.render(renderer);
    renderer.setRenderTarget(prevTarget);
    const t = this._accum[0];
    this._accum[0] = this._accum[1];
    this._accum[1] = t;
    this.frame++;
    this.stats.renderMs = performance.now() - t0;
    return this._accum[0].texture;
  }

  /** The render target holding the latest accumulated image. */
  get outputTarget() {
    return this._accum?.[0] ?? null;
  }

  /** Reads the training samples' (prediction - target) residuals and targets back: test / debug helper. */
  readTrainingError(renderer) {
    const n = this.sampleCount;
    const res = new Float32Array(n * 4), tgt = new Float32Array(n * 4), pos = new Float32Array(n * 4);
    const { width, height } = this._samples;
    renderer.readRenderTargetPixels(this._samples, 0, 0, width, height, res, undefined, 3);
    renderer.readRenderTargetPixels(this._samples, 0, 0, width, height, tgt, undefined, 2);
    renderer.readRenderTargetPixels(this._samples, 0, 0, width, height, pos, undefined, 0);
    let se = 0, ss = 0, count = 0;
    for (let i = 0; i < n; i++) {
      if (pos[i * 4 + 3] < 0.5) continue;
      for (let c = 0; c < 3; c++) {
        se += res[i * 4 + c] ** 2;
        ss += tgt[i * 4 + c] ** 2;
      }
      count++;
    }
    return { relativeMse: ss > 0 ? se / ss : 0, samples: count };
  }

  dispose() {
    for (const rt of [...this._coeff, this._samples, this._slots, ...(this._accum || [])]) rt.dispose();
    this._trackPoints.geometry.dispose();
    this.trackMaterial.dispose();
    this.trainMaterial.dispose();
    this.updateMaterial.dispose();
    this.renderMaterial.dispose();
    this._quad.dispose();
  }

  _syncFrame(camera, u) {
    camera.updateMatrixWorld();
    u.uCamWorld.value.copy(camera.matrixWorld);
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    u.uSeed.value = (this.rng() * 0xffffffff) >>> 0;
    let count = 0;
    for (const light of this.lights) {
      if (light.visible === false || !(light.intensity > 0)) continue;
      if (count >= MAX_LIGHTS) {
        if (!this._warnedLights) console.warn(`RadianceCacheSH: only the first ${MAX_LIGHTS} visible lights are traced; extra lights are ignored`);
        this._warnedLights = true;
        break;
      }
      if (light.isObject3D) _p.setFromMatrixPosition(light.matrixWorld);
      else _p.copy(light.position);
      this._lightPos[count].copy(_p);
      this._lightColor[count].set(light.color.r, light.color.g, light.color.b).multiplyScalar(light.intensity);
      count++;
    }
    u.uLightCount.value = count;
  }
}
