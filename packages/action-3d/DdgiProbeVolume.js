// Dynamic diffuse global illumination probe volume (TODO BG1 + G4) for WebGL2, traced with `GpuSceneBVH`.
//
// BG1 — Z. Majercik, J.-P. Guertin, D. Nowrouzezahrai, M. McGuire, "Dynamic Diffuse Global Illumination with
// Ray-Traced Irradiance Fields", Journal of Computer Graphics Techniques (JCGT) 8(2), 2019,
// https://jcgt.org/published/0008/02/01/ . A grid of probes traces rays every frame (spherical-Fibonacci directions
// under a random per-frame rotation); hits are shaded with direct light, emission and the previous frame's
// irradiance field (multi-bounce); results are blended with hysteresis into octahedral irradiance and
// mean / mean² distance atlases (1-texel borders). Shading interpolates the 8 surrounding probes with trilinear,
// smooth-backface and Chebyshev visibility weights plus normal / view bias and weight crushing.
// Additions on top of the 2019 paper: the blend weight is min(hysteresis, n / (n + 1)) for the n-th update since a
// reset (a running mean until the hysteresis horizon, so sparsely updated probes still converge), and an
// RTXGI-style change trigger restarts the average when the probe-wide mean radiance moves by more than
// `changeThreshold` beyond 3 standard errors (fast light-change propagation without noise-driven resets).
//
// G4 — T. You, W. Seo, D. Han, I. Ihm, "Mobile-DDGI: Lightweight Probe-Based Global Illumination via Adaptive
// Budget Allocation", I3D 2026 Companion, https://doi.org/10.1145/3807895.3807920 . Under a fixed per-frame probe
// (= ray) budget: (1) newly entering / uninitialised probes ("freshman") are updated first, (2) two thirds of the
// remaining budget goes to the probes with the highest importance rho = w_ref * w_dist * w_center, (3) the rest is
// spent round-robin. w_ref = 1 if the probe is referenced by visible shading points else w_ref_min (0.1);
// w_dist = 1 if |p - c| < k else exp(-(|p - c| - k)); w_center = max(1 - smoothstep(0.7, 1, |ndc|), w_center_min).
// The camera-attached tracking window (logical index scrolling) is supported through `setCenter()`.
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { GPU_SCENE_BVH_GLSL } from "./GpuSceneBVH.js";

/** Probe states (Mobile-DDGI): freshman probes have no valid data and are updated before anything else. */
export const DDGI_PROBE_FRESHMAN = 0;
export const DDGI_PROBE_ACTIVE = 1;

/**
 * GLSL (ES 3.0) irradiance-field query. Uniforms come from `DdgiProbeVolume.uniforms`.
 * `vec3 ddgiSampleIrradiance(vec3 P, vec3 N, vec3 V)` returns the cosine-weighted mean radiance E / pi around N at
 * world position P (V = unit direction from P toward the viewer); outgoing diffuse radiance is `albedo * value`.
 */
export const DDGI_GLSL = /* glsl */ `
uniform sampler2D ddgiIrradiance;
uniform sampler2D ddgiDepth;
uniform vec3 ddgiOrigin;
uniform vec3 ddgiSpacing;
uniform vec3 ddgiCounts;
uniform vec3 ddgiScroll;
uniform vec4 ddgiLayout; // atlas columns, irradiance tile texels, depth tile texels, unused
uniform vec2 ddgiBias;   // normal bias, view bias (in units of the smallest probe spacing)

vec2 ddgiSignNotZero(vec2 v) { return vec2(v.x >= 0.0 ? 1.0 : -1.0, v.y >= 0.0 ? 1.0 : -1.0); }
vec2 ddgiOctEncode(vec3 v) {
  vec2 r = v.xy / (abs(v.x) + abs(v.y) + abs(v.z));
  return v.z < 0.0 ? (1.0 - abs(r.yx)) * ddgiSignNotZero(r) : r;
}
vec3 ddgiOctDecode(vec2 o) {
  vec3 v = vec3(o, 1.0 - abs(o.x) - abs(o.y));
  if (v.z < 0.0) v.xy = (1.0 - abs(v.yx)) * ddgiSignNotZero(v.xy);
  return normalize(v);
}
int ddgiPhysicalIndex(ivec3 logical) {
  ivec3 c = ivec3(ddgiCounts + 0.5);
  ivec3 p = (logical + ivec3(ddgiScroll + 0.5)) % c;
  return p.x + c.x * (p.y + c.y * p.z);
}
ivec3 ddgiLogicalFromPhysical(int probe) {
  ivec3 c = ivec3(ddgiCounts + 0.5);
  ivec3 p = ivec3(probe % c.x, (probe / c.x) % c.y, probe / (c.x * c.y));
  return (p - ivec3(ddgiScroll + 0.5) + c) % c;
}
vec3 ddgiProbePosition(ivec3 logical) { return ddgiOrigin + vec3(logical) * ddgiSpacing; }
vec2 ddgiAtlasUV(int probe, vec2 oct, float texels, vec2 atlasSize) {
  int cols = int(ddgiLayout.x + 0.5);
  vec2 tile = vec2(float(probe % cols), float(probe / cols)) * texels;
  return (tile + 1.0 + (oct * 0.5 + 0.5) * (texels - 2.0)) / atlasSize;
}

vec3 ddgiSampleIrradiance(vec3 P, vec3 N, vec3 V) {
  vec2 irrSize = vec2(textureSize(ddgiIrradiance, 0));
  vec2 depSize = vec2(textureSize(ddgiDepth, 0));
  ivec3 maxIdx = ivec3(ddgiCounts + 0.5) - 1;
  float minSpacing = min(ddgiSpacing.x, min(ddgiSpacing.y, ddgiSpacing.z));
  vec3 bp = P + (N * ddgiBias.x + V * ddgiBias.y) * minSpacing;
  vec3 rel = (bp - ddgiOrigin) / ddgiSpacing;
  ivec3 base = clamp(ivec3(floor(rel)), ivec3(0), maxIdx);
  vec3 alpha = clamp(rel - vec3(base), 0.0, 1.0);
  vec2 octN = ddgiOctEncode(N);
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int i = 0; i < 8; i++) {
    ivec3 off = ivec3(i, i >> 1, i >> 2) & 1;
    ivec3 l = clamp(base + off, ivec3(0), maxIdx);
    vec3 pp = ddgiProbePosition(l);
    vec3 tri3 = mix(1.0 - alpha, alpha, vec3(off));
    vec3 toProbe = normalize(pp - P);
    float w = (dot(toProbe, N) + 1.0) * 0.5;
    w = w * w + 0.2; // smooth backface test
    int idx = ddgiPhysicalIndex(l);
    vec3 fromProbe = bp - pp;
    float r = length(fromProbe);
    vec2 m = texture(ddgiDepth, ddgiAtlasUV(idx, ddgiOctEncode(r > 1e-5 ? fromProbe / r : N), ddgiLayout.z, depSize)).rg;
    if (r > m.x) {
      float variance = abs(m.x * m.x - m.y);
      float d = r - m.x;
      float cheb = variance / (variance + d * d);
      w *= max(0.05, cheb * cheb * cheb);
    }
    w = max(1e-6, w);
    if (w < 0.2) w *= w * w * 25.0; // crush tiny weights (light leaks)
    w *= tri3.x * tri3.y * tri3.z;
    sum += texture(ddgiIrradiance, ddgiAtlasUV(idx, octN, ddgiLayout.y, irrSize)).rgb * w;
    wsum += w;
  }
  return wsum > 0.0 ? sum / wsum : vec3(0.0);
}
`;

const MAX_LIGHTS = 4;

const QUAD_VERT = "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }";

const FIB_GLSL = /* glsl */ `
vec3 ddgiFibonacciDir(int i, int n) {
  float fi = float(i);
  float phi = 6.28318530718 * fract(fi * 0.61803398875);
  float cosT = 1.0 - (2.0 * fi + 1.0) / float(n);
  float sinT = sqrt(max(0.0, 1.0 - cosT * cosT));
  return vec3(cos(phi) * sinT, sin(phi) * sinT, cosT);
}
`;

const TRACE_FRAG = /* glsl */ `
precision highp float; precision highp int; precision highp usampler2D; precision highp sampler2D;
${GPU_SCENE_BVH_GLSL}
${DDGI_GLSL}
${FIB_GLSL}
uniform sampler2D uSlots;
uniform mat3 uRayRotation;
uniform vec3 uLightPos[${MAX_LIGHTS}];
uniform vec3 uLightColor[${MAX_LIGHTS}];
uniform int uLightCount;
uniform vec3 uSky;
uniform float uEnergy;
uniform float uMaxDistance;
layout(location = 0) out vec4 outRay;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  int slotW = textureSize(uSlots, 0).x;
  int probe = int(texelFetch(uSlots, ivec2(c.y % slotW, c.y / slotW), 0).r + 0.5);
  vec3 ro = ddgiProbePosition(ddgiLogicalFromPhysical(probe));
  vec3 rd = uRayRotation * ddgiFibonacciDir(c.x, RAYS_PER_PROBE);
  SceneHit h;
  if (!sceneTrace(ro, rd, h)) { outRay = vec4(uSky, 1e27); return; }
  // Backface hit: the probe sees the inside of geometry; zero radiance, shortened negative distance (DDGI).
  if (h.frontFace < 0.0) { outRay = vec4(0.0, 0.0, 0.0, -0.2 * h.dist); return; }
  vec3 direct = vec3(0.0);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uLightCount) break;
    vec3 toL = uLightPos[i] - h.position;
    float d2 = max(dot(toL, toL), 1e-4);
    float ndl = dot(h.normal, toL);
    if (ndl <= 0.0) continue;
    if (!sceneVisible(h.position, h.faceNormal, uLightPos[i])) continue;
    direct += uLightColor[i] * ndl * inversesqrt(d2) / d2;
  }
  // Infinite bounces: the previous frame's irradiance field shades the hit.
  vec3 indirect = ddgiSampleIrradiance(h.position, h.normal, -rd) * uEnergy;
  outRay = vec4(h.emissive + h.albedo * (direct * 0.31830988618 + indirect), min(h.dist, uMaxDistance));
}
`;

const UPDATE_FRAG = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D;
${DDGI_GLSL}
${FIB_GLSL}
uniform sampler2D uRays;
uniform sampler2D uPrev;
uniform sampler2D uProbeInfo; // per probe tile: r = slot (-1 = not updated), g = 1 reset (freshman)
uniform mat3 uRayRotation;
uniform float uHysteresis;
uniform float uChangeThreshold;
uniform float uDepthSharpness;
uniform float uMaxDistance;
uniform int uProbeCount;
layout(location = 0) out vec4 outValue;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 prev = texelFetch(uPrev, px, 0);
  ivec2 tile = px / TEXELS;
  int probe = tile.x + tile.y * int(ddgiLayout.x + 0.5);
  if (probe >= uProbeCount) { outValue = prev; return; }
  vec4 info = texelFetch(uProbeInfo, tile, 0);
  if (info.r < -0.5) { outValue = prev; return; }
  int slot = int(info.r + 0.5);
  // Border texels copy the octahedrally adjacent interior texel (computed directly, no extra pass).
  ivec2 l = px - tile * TEXELS;
  const int n = TEXELS - 1;
  bool row = l.y == 0 || l.y == n;
  bool col = l.x == 0 || l.x == n;
  if (row && col) l = ivec2(l.x == 0 ? n - 1 : 1, l.y == 0 ? n - 1 : 1);
  else if (row) l = ivec2(n - l.x, l.y == 0 ? 1 : n - 1);
  else if (col) l = ivec2(l.x == 0 ? 1 : n - 1, n - l.y);
  vec3 dir = ddgiOctDecode(((vec2(l - 1) + 0.5) / float(TEXELS - 2)) * 2.0 - 1.0);
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
#ifndef DDGI_DEPTH
  // Previous probe-wide mean radiance: the sphere average of the cosine-convolved irradiance texels equals the
  // mean incident radiance, so it is recovered from the probe's previous tile without extra storage.
  vec3 prevMean = vec3(0.0);
  for (int y = 1; y < TEXELS - 1; y++)
    for (int x = 1; x < TEXELS - 1; x++) prevMean += texelFetch(uPrev, tile * TEXELS + ivec2(x, y), 0).rgb;
  prevMean /= float((TEXELS - 2) * (TEXELS - 2));
  float prevMax = max(prevMean.r, max(prevMean.g, prevMean.b));
  vec3 rayMean = vec3(0.0);
  vec3 raySq = vec3(0.0);
  float rayCount = 0.0;
#endif
  for (int r = 0; r < RAYS_PER_PROBE; r++) {
    vec4 ray = texelFetch(uRays, ivec2(r, slot), 0);
    vec3 rd = uRayRotation * ddgiFibonacciDir(r, RAYS_PER_PROBE);
    float cosine = max(0.0, dot(dir, rd));
#ifdef DDGI_DEPTH
    float w = pow(cosine, uDepthSharpness);
    float d = min(abs(ray.a), uMaxDistance);
    sum.xy += w * vec2(d, d * d);
#else
    if (ray.a < 0.0) continue;
    float w = cosine;
    sum += w * ray.rgb;
    // Winsorised (clamped at 3x the previous probe mean) so fireflies cannot fake a lighting change.
    vec3 wl = prevMax > 0.0 ? min(ray.rgb, vec3(3.0 * prevMax)) : ray.rgb;
    rayMean += wl;
    raySq += wl * wl;
    rayCount += 1.0;
#endif
    wsum += w;
  }
  if (wsum <= 1e-6) { outValue = prev; return; }
  vec3 result = sum / wsum;
  // Alpha holds the number of blended updates since the last reset. The blend weight is
  // h = min(hysteresis, count / (count + 1)): a running mean until the count reaches the hysteresis horizon, then
  // the paper's exponential hysteresis. Probes updated only every few frames (budgeted updates) therefore still
  // converge in a handful of updates instead of 1 / (1 - hysteresis) of them.
  float updates = info.g > 0.5 ? 0.0 : prev.a;
#ifndef DDGI_DEPTH
  // Fast convergence on large radiometric changes (RTXGI-style hysteresis drop), detected on the probe-wide mean
  // radiance per channel, which is far less noisy than a single texel's estimate. The change must exceed both
  // uChangeThreshold (relative) and 3 standard errors of this frame's mean, so ray noise alone never triggers it.
  // A detected change restarts the running average from this frame's estimate.
  float cnt = max(rayCount, 1.0);
  vec3 m = rayMean / cnt;
  vec3 stdErr = sqrt(max(raySq / cnt - m * m, 0.0) / cnt);
  vec3 change = abs(m - prevMean) - 3.0 * stdErr;
  if (max(change.r, max(change.g, change.b)) > uChangeThreshold * max(prevMax, 1e-4)) updates = 0.0;
#endif
  float h = min(uHysteresis, updates / (updates + 1.0));
  outValue = vec4(mix(result, prev.rgb, h), min(updates + 1.0, 1024.0));
}
`;

const _v = new THREE.Vector3();
const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m4 = new THREE.Matrix4();
const _viewProj = new THREE.Matrix4();
const _cell = new THREE.Vector3();
const _ndc = new THREE.Vector3();
const _hit = { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0, faceIndex: 0 };
const _clearColor = new THREE.Color();

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * DDGI irradiance-field probe grid (Majercik et al. 2019) with the Mobile-DDGI adaptive per-frame probe budget
 * (You et al. 2026). Probe rays are traced by a fragment shader through a `GpuSceneBVH`.
 *
 * ```js
 * const tracer = new GpuSceneBVH().build(scene);
 * const ddgi = new DdgiProbeVolume({ tracer, origin, spacing, counts: [8, 4, 8], lights: [pointLight], budget: 32 });
 * patchDdgiMaterial(wallMaterial, ddgi);
 * // per frame
 * ddgi.update(renderer, camera);
 * ```
 * `budget = 0` (default) updates every probe each frame (full DDGI); `budget = B` updates B probes per frame
 * chosen by the Mobile-DDGI policy (`policy: "importance"`) or plain round-robin (`policy: "roundRobin"`).
 * `distanceThreshold` is the paper's k (must exceed the probe spacing); the default 4 x the largest spacing suits a
 * single volume that covers whole rooms (the paper uses camera-attached cascades, each with its own budget).
 * `lights` are point lights (`THREE.PointLight` or `{ position, color, intensity }`); at most 4 visible lights are
 * traced (a one-time console warning reports extra lights), plus emissive surfaces and the constant `sky`.
 */
export class DdgiProbeVolume {
  constructor({
    tracer,
    origin = new THREE.Vector3(),
    spacing = new THREE.Vector3(1, 1, 1),
    counts = [4, 4, 4],
    raysPerProbe = 64,
    irradianceTexels = 8,
    depthTexels = 16,
    hysteresis = 0.97,
    changeThreshold = 0.25,
    depthSharpness = 50,
    normalBias = 0.045,
    viewBias = 0.18,
    energyConservation = 0.95,
    maxRayDistance = 0,
    sky = new THREE.Color(0, 0, 0),
    lights = [],
    budget = 0,
    policy = "importance",
    refWeightMin = 0.1,
    centerWeightMin = 0.1,
    distanceThreshold = 0,
    importanceShare = 2 / 3,
    referenceGrid = [24, 14],
    rng = Math.random,
  } = {}) {
    if (!tracer) throw new Error("DdgiProbeVolume: a built GpuSceneBVH `tracer` is required");
    this.tracer = tracer;
    this.rng = rng;
    this.counts = Int32Array.from(counts);
    this.probeCount = counts[0] * counts[1] * counts[2];
    this.spacing = spacing.isVector3 ? spacing.clone() : new THREE.Vector3(spacing, spacing, spacing);
    this.origin = origin.clone();
    this.originCell = new Int32Array(3); // world cell of logical probe (0,0,0) relative to `gridAnchor`
    this.gridAnchor = origin.clone();
    this.raysPerProbe = raysPerProbe;
    this.hysteresis = hysteresis;
    this.changeThreshold = changeThreshold;
    this.depthSharpness = depthSharpness;
    this.energyConservation = energyConservation;
    const maxSpacing = Math.max(this.spacing.x, this.spacing.y, this.spacing.z);
    this.maxRayDistance = maxRayDistance || 1.5 * this.spacing.length();
    this.sky = sky.clone();
    this.lights = lights;
    this.budget = budget;
    this.policy = policy;
    this.refWeightMin = refWeightMin;
    this.centerWeightMin = centerWeightMin;
    this.distanceThreshold = distanceThreshold || 4 * maxSpacing;
    this.importanceShare = importanceShare;
    this.referenceGrid = referenceGrid;

    const n = this.probeCount;
    this.states = new Uint8Array(n).fill(DDGI_PROBE_FRESHMAN);
    this.referenced = new Uint8Array(n);
    this.importance = new Float32Array(n);
    this.selected = new Uint8Array(n);
    this.order = new Uint32Array(n);
    this.slots = new Int32Array(n);
    this.slotCount = 0;
    this.roundRobin = 0;
    this.frame = 0;
    this.totalRays = 0;
    this.stats = { probesUpdated: 0, rays: 0, freshman: 0, prioritized: 0, roundRobin: 0, referenced: 0, ms: 0 };
    this._byImportance = (a, b) => this.importance[b] - this.importance[a] || a - b;

    // Atlas layout: probes tiled row-major in a near-square grid.
    this.atlasCols = Math.ceil(Math.sqrt(n));
    this.atlasRows = Math.ceil(n / this.atlasCols);
    this.irradianceTexels = irradianceTexels;
    this.depthTexels = depthTexels;
    // Atlases (ping-pong pairs) are created on the first update, once the float-filtering support is known.
    this._irr = null;
    this._dep = null;
    this._atlasType = THREE.HalfFloatType;
    this._cur = 0;

    this.rayTarget = new THREE.WebGLRenderTarget(raysPerProbe, n, {
      type: THREE.FloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
    });
    const slotW = Math.min(n, 256);
    this._slotData = new Float32Array(slotW * Math.ceil(n / slotW) * 4);
    this.slotTexture = new THREE.DataTexture(this._slotData, slotW, Math.ceil(n / slotW), THREE.RGBAFormat, THREE.FloatType);
    this._infoData = new Float32Array(this.atlasCols * this.atlasRows * 4);
    this.probeInfoTexture = new THREE.DataTexture(this._infoData, this.atlasCols, this.atlasRows, THREE.RGBAFormat, THREE.FloatType);

    this.uniforms = {
      ddgiIrradiance: { value: null },
      ddgiDepth: { value: null },
      ddgiOrigin: { value: this.origin },
      ddgiSpacing: { value: this.spacing },
      ddgiCounts: { value: new THREE.Vector3(counts[0], counts[1], counts[2]) },
      ddgiScroll: { value: new THREE.Vector3() },
      ddgiLayout: { value: new THREE.Vector4(this.atlasCols, irradianceTexels, depthTexels, 0) },
      ddgiBias: { value: new THREE.Vector2(normalBias, viewBias) },
    };

    this._rayRotation = new THREE.Matrix3();
    this._lightPos = Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3());
    this._lightColor = Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3());
    this.traceMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      defines: { RAYS_PER_PROBE: raysPerProbe },
      uniforms: {
        ...tracer.uniforms,
        ...this.uniforms,
        uSlots: { value: this.slotTexture },
        uRayRotation: { value: this._rayRotation },
        uLightPos: { value: this._lightPos },
        uLightColor: { value: this._lightColor },
        uLightCount: { value: 0 },
        uSky: { value: this.sky },
        uEnergy: { value: energyConservation },
        uMaxDistance: { value: this.maxRayDistance },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: TRACE_FRAG,
    });
    const updateMaterial = (texels, depth) =>
      new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        defines: { RAYS_PER_PROBE: raysPerProbe, TEXELS: texels, ...(depth ? { DDGI_DEPTH: 1 } : {}) },
        uniforms: {
          ...this.uniforms,
          uRays: { value: this.rayTarget.texture },
          uPrev: { value: null },
          uProbeInfo: { value: this.probeInfoTexture },
          uRayRotation: { value: this._rayRotation },
          uHysteresis: { value: hysteresis },
          uChangeThreshold: { value: changeThreshold },
          uDepthSharpness: { value: depthSharpness },
          uMaxDistance: { value: this.maxRayDistance },
          uProbeCount: { value: n },
        },
        vertexShader: QUAD_VERT,
        fragmentShader: UPDATE_FRAG,
      });
    this.irradianceMaterial = updateMaterial(irradianceTexels, false);
    this.depthMaterial = updateMaterial(depthTexels, true);
    this._quad = new FullScreenQuad(this.traceMaterial);
    this.atlasWidth = this.atlasCols * irradianceTexels;
    this.atlasHeight = this.atlasRows * irradianceTexels;
  }

  /** Bytes of GPU memory held by the atlases and the ray buffer. */
  get memoryBytes() {
    const bpp = this._atlasType === THREE.FloatType ? 16 : 8;
    const tiles = this.atlasCols * this.atlasRows;
    const atlasTexels = tiles * (this.irradianceTexels ** 2 + this.depthTexels ** 2);
    return 2 * atlasTexels * bpp + this.raysPerProbe * this.probeCount * 16;
  }

  /** World position of the probe with physical (storage) index `probe`. */
  probePosition(probe, target = new THREE.Vector3()) {
    const [cx, cy, cz] = this.counts;
    const sx = this.uniforms.ddgiScroll.value;
    const px = probe % cx;
    const py = Math.floor(probe / cx) % cy;
    const pz = Math.floor(probe / (cx * cy));
    const lx = (px - sx.x + cx) % cx;
    const ly = (py - sx.y + cy) % cy;
    const lz = (pz - sx.z + cz) % cz;
    return target.set(lx, ly, lz).multiply(this.spacing).add(this.origin);
  }

  /** Physical index of the probe at logical grid coordinate (lx, ly, lz). */
  physicalIndex(lx, ly, lz) {
    const [cx, cy, cz] = this.counts;
    const s = this.uniforms.ddgiScroll.value;
    return ((lx + s.x) % cx) + cx * (((ly + s.y) % cy) + cy * ((lz + s.z) % cz));
  }

  /**
   * Tracking window (Mobile-DDGI / RTXGI infinite scrolling): re-centres the grid on `center`, snapped to whole probe
   * cells relative to the construction origin. Only logical indices move; probes that enter the window keep their
   * storage slot, are flagged freshman and get updated first.
   */
  setCenter(center) {
    const [cx, cy, cz] = this.counts;
    const half = _v.set(cx - 1, cy - 1, cz - 1).multiply(this.spacing).multiplyScalar(0.5);
    _cell.copy(center).sub(half).sub(this.gridAnchor).divide(this.spacing);
    const nx = Math.round(_cell.x), ny = Math.round(_cell.y), nz = Math.round(_cell.z);
    const dx = nx - this.originCell[0], dy = ny - this.originCell[1], dz = nz - this.originCell[2];
    if (!dx && !dy && !dz) return false;
    this.originCell[0] = nx;
    this.originCell[1] = ny;
    this.originCell[2] = nz;
    const mod = (a, m) => ((a % m) + m) % m;
    this.uniforms.ddgiScroll.value.set(mod(nx, cx), mod(ny, cy), mod(nz, cz));
    this.origin.set(nx, ny, nz).multiply(this.spacing).add(this.gridAnchor);
    for (let lz = 0; lz < cz; lz++) {
      for (let ly = 0; ly < cy; ly++) {
        for (let lx = 0; lx < cx; lx++) {
          // Previous logical coordinate of this world cell; outside the old window -> newly entering probe.
          const ox = lx + dx, oy = ly + dy, oz = lz + dz;
          if (ox < 0 || oy < 0 || oz < 0 || ox >= cx || oy >= cy || oz >= cz) this.states[this.physicalIndex(lx, ly, lz)] = DDGI_PROBE_FRESHMAN;
        }
      }
    }
    return true;
  }

  /**
   * Marks probes referenced by visible shading (w_ref): CPU rays through a `referenceGrid` of camera pixels hit the
   * scene, and the 8 probes interpolated at each (biased) hit are flagged. Returns the number of referenced probes.
   */
  markReferenced(camera) {
    this.referenced.fill(0);
    const [gx, gy] = this.referenceGrid;
    const [cx, cy, cz] = this.counts;
    const minSpacing = Math.min(this.spacing.x, this.spacing.y, this.spacing.z);
    const bias = this.uniforms.ddgiBias.value;
    _p.setFromMatrixPosition(camera.matrixWorld);
    for (let j = 0; j < gy; j++) {
      for (let i = 0; i < gx; i++) {
        _dir.set(((i + 0.5) / gx) * 2 - 1, ((j + 0.5) / gy) * 2 - 1, 0.5).unproject(camera).sub(_p).normalize();
        const hit = this.tracer.raycastFirst(_p, _dir, _hit);
        if (!hit) continue;
        // Same biased lookup position as ddgiSampleIrradiance (V = -dir).
        _v.copy(hit.point).addScaledVector(hit.normal, bias.x * minSpacing).addScaledVector(_dir, -bias.y * minSpacing);
        _v.sub(this.origin).divide(this.spacing);
        const bx = Math.min(cx - 1, Math.max(0, Math.floor(_v.x)));
        const by = Math.min(cy - 1, Math.max(0, Math.floor(_v.y)));
        const bz = Math.min(cz - 1, Math.max(0, Math.floor(_v.z)));
        for (let k = 0; k < 8; k++) {
          const lx = Math.min(cx - 1, bx + (k & 1));
          const ly = Math.min(cy - 1, by + ((k >> 1) & 1));
          const lz = Math.min(cz - 1, bz + ((k >> 2) & 1));
          this.referenced[this.physicalIndex(lx, ly, lz)] = 1;
        }
      }
    }
    let count = 0;
    for (let p = 0; p < this.probeCount; p++) count += this.referenced[p];
    return count;
  }

  /** Mobile-DDGI probe importance rho = w_ref * w_dist * w_center for every probe (uses `referenced`). */
  computeImportance(camera) {
    _viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _n.setFromMatrixPosition(camera.matrixWorld);
    const e = _viewProj.elements;
    const k = this.distanceThreshold;
    for (let p = 0; p < this.probeCount; p++) {
      this.probePosition(p, _v);
      const wRef = this.referenced[p] ? 1 : this.refWeightMin;
      const d = _v.distanceTo(_n);
      const wDist = d < k ? 1 : Math.exp(-(d - k));
      const w = e[3] * _v.x + e[7] * _v.y + e[11] * _v.z + e[15];
      let nd = 1;
      if (w > 1e-6) {
        _ndc.copy(_v).applyMatrix4(_viewProj);
        nd = Math.min(1, Math.hypot(_ndc.x, _ndc.y));
      }
      const wCenter = Math.max(1 - smoothstep(0.7, 1, nd), this.centerWeightMin);
      this.importance[p] = wRef * wDist * wCenter;
    }
    return this.importance;
  }

  /**
   * Chooses the probes to trace this frame into `slots` (Mobile-DDGI budget allocation). Full DDGI (`budget <= 0`
   * or >= probe count) selects every probe. Returns the slot count.
   */
  selectProbes(camera) {
    const n = this.probeCount;
    const s = this.stats;
    s.freshman = s.prioritized = s.roundRobin = 0;
    if (!this.budget || this.budget >= n) {
      for (let p = 0; p < n; p++) this.slots[p] = p;
      this.slotCount = n;
      return n;
    }
    const budget = Math.max(1, Math.floor(this.budget));
    this.selected.fill(0);
    let count = 0;
    // (1) freshman probes first.
    for (let p = 0; p < n && count < budget; p++) {
      if (this.states[p] !== DDGI_PROBE_FRESHMAN) continue;
      this.selected[p] = 1;
      this.slots[count++] = p;
      s.freshman++;
    }
    // (2) importance-ranked share of the remaining budget.
    if (this.policy === "importance" && count < budget && camera) {
      s.referenced = this.markReferenced(camera);
      this.computeImportance(camera);
      for (let p = 0; p < n; p++) this.order[p] = p;
      this.order.sort(this._byImportance);
      const quota = count + Math.floor((budget - count) * this.importanceShare);
      for (let i = 0; i < n && count < quota; i++) {
        const p = this.order[i];
        if (this.selected[p]) continue;
        this.selected[p] = 1;
        this.slots[count++] = p;
        s.prioritized++;
      }
    }
    // (3) the rest round-robin.
    for (let tries = 0; tries < n && count < budget; tries++) {
      const p = this.roundRobin;
      this.roundRobin = (this.roundRobin + 1) % n;
      if (this.selected[p]) continue;
      this.selected[p] = 1;
      this.slots[count++] = p;
      s.roundRobin++;
    }
    this.slotCount = count;
    return count;
  }

  /**
   * One DDGI frame: select probes, trace `raysPerProbe` rays for each selected probe and blend them into the
   * irradiance / distance atlases. `camera` drives the Mobile-DDGI importance metric (optional for full DDGI).
   */
  update(renderer, camera = null) {
    const t0 = performance.now();
    this._ensureAtlases(renderer);
    const count = this.selectProbes(camera);
    const n = this.probeCount;
    for (let i = 0; i < count; i++) this._slotData[i * 4] = this.slots[i];
    this.slotTexture.needsUpdate = true;
    // Probe info texture: one texel per atlas tile, so probe p lives at texel p.
    for (let p = 0; p < n; p++) this._infoData[p * 4] = -1;
    for (let i = 0; i < count; i++) {
      const p = this.slots[i];
      const o = p * 4;
      this._infoData[o] = i;
      this._infoData[o + 1] = this.states[p] === DDGI_PROBE_FRESHMAN ? 1 : 0;
      this.states[p] = DDGI_PROBE_ACTIVE;
    }
    this.probeInfoTexture.needsUpdate = true;
    this._syncLights();
    this._randomRotation();

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    // Trace: one row per slot, one column per ray.
    this.rayTarget.viewport.set(0, 0, this.raysPerProbe, count);
    this.rayTarget.scissor.set(0, 0, this.raysPerProbe, count);
    this.rayTarget.scissorTest = true;
    this._quad.material = this.traceMaterial;
    renderer.setRenderTarget(this.rayTarget);
    this._quad.render(renderer);
    // Blend into the other ping-pong atlases.
    const src = this._cur, dst = 1 - this._cur;
    this.irradianceMaterial.uniforms.uPrev.value = this._irr[src].texture;
    this._quad.material = this.irradianceMaterial;
    renderer.setRenderTarget(this._irr[dst]);
    this._quad.render(renderer);
    this.depthMaterial.uniforms.uPrev.value = this._dep[src].texture;
    this._quad.material = this.depthMaterial;
    renderer.setRenderTarget(this._dep[dst]);
    this._quad.render(renderer);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    this._cur = dst;
    this.uniforms.ddgiIrradiance.value = this._irr[dst].texture;
    this.uniforms.ddgiDepth.value = this._dep[dst].texture;

    const rays = count * this.raysPerProbe;
    this.frame++;
    this.totalRays += rays;
    this.stats.probesUpdated = count;
    this.stats.rays = rays;
    this.stats.ms = performance.now() - t0;
    return this.stats;
  }

  /** Reads the irradiance atlas back (Float32 RGBA, `atlasWidth x atlasHeight`). Test / debug helper. */
  readIrradiance(renderer, out = null) {
    this._ensureAtlases(renderer);
    const rt = this._irr[this._cur];
    const buf = out || new Float32Array(rt.width * rt.height * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, buf);
    return buf;
  }

  /**
   * Stored value (E / pi) of physical probe `probe` in direction `dir`, from a buffer returned by `readIrradiance`
   * (nearest interior texel).
   */
  irradianceAt(buffer, probe, dir, target = new THREE.Vector3()) {
    const t = this.irradianceTexels;
    const inner = t - 2;
    const l1 = Math.abs(dir.x) + Math.abs(dir.y) + Math.abs(dir.z);
    let ox = dir.x / l1, oy = dir.y / l1;
    if (dir.z < 0) {
      const ax = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1);
      const ay = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1);
      ox = ax;
      oy = ay;
    }
    const tx = Math.min(inner - 1, Math.floor((ox * 0.5 + 0.5) * inner));
    const ty = Math.min(inner - 1, Math.floor((oy * 0.5 + 0.5) * inner));
    const x = (probe % this.atlasCols) * t + 1 + tx;
    const y = Math.floor(probe / this.atlasCols) * t + 1 + ty;
    const o = (y * this.atlasWidth + x) * 4;
    return target.set(buffer[o], buffer[o + 1], buffer[o + 2]);
  }

  /** Marks every probe freshman (next updates reset hysteresis), e.g. after a scene teleport. */
  reset() {
    this.states.fill(DDGI_PROBE_FRESHMAN);
  }

  /**
   * Copies the probe data of `source` (a volume with the same `counts` and atlas texel sizes): irradiance and
   * distance atlases including their per-probe blend counts, probe states and the tracking-window position.
   * Use it to warm-start a volume, e.g. to compare update policies from an identical state.
   */
  copyFrom(source, renderer) {
    if (source.probeCount !== this.probeCount || source.irradianceTexels !== this.irradianceTexels || source.depthTexels !== this.depthTexels) {
      throw new Error("DdgiProbeVolume.copyFrom: source layout differs");
    }
    this._ensureAtlases(renderer);
    source._ensureAtlases(renderer);
    this._copyMaterial ??= new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: { uSrc: { value: null } },
      vertexShader: QUAD_VERT,
      fragmentShader: "precision highp float; uniform sampler2D uSrc; layout(location = 0) out vec4 o; void main() { o = texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0); }",
    });
    const prev = renderer.getRenderTarget();
    this._quad.material = this._copyMaterial;
    for (const [src, dst] of [[source._irr[source._cur], this._irr[this._cur]], [source._dep[source._cur], this._dep[this._cur]]]) {
      this._copyMaterial.uniforms.uSrc.value = src.texture;
      renderer.setRenderTarget(dst);
      this._quad.render(renderer);
    }
    renderer.setRenderTarget(prev);
    this.states.set(source.states);
    this.originCell.set(source.originCell);
    this.origin.copy(source.origin);
    this.uniforms.ddgiScroll.value.copy(source.uniforms.ddgiScroll.value);
    return this;
  }

  dispose() {
    for (const rt of [...(this._irr || []), ...(this._dep || []), this.rayTarget]) rt.dispose();
    this.slotTexture.dispose();
    this.probeInfoTexture.dispose();
    this.traceMaterial.dispose();
    this.irradianceMaterial.dispose();
    this.depthMaterial.dispose();
    this._quad.dispose();
    this._copyMaterial?.dispose();
  }

  _makeAtlas(texels) {
    return new THREE.WebGLRenderTarget(this.atlasCols * texels, this.atlasRows * texels, {
      type: this._atlasType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      generateMipmaps: false,
    });
  }

  _ensureAtlases(renderer) {
    if (this._irr) return;
    // Bilinear filtering of 32-bit float needs OES_texture_float_linear; half float is always filterable.
    this._atlasType = renderer.extensions.has("OES_texture_float_linear") ? THREE.FloatType : THREE.HalfFloatType;
    this._irr = [0, 1].map(() => this._makeAtlas(this.irradianceTexels));
    this._dep = [0, 1].map(() => this._makeAtlas(this.depthTexels));
    const prev = renderer.getRenderTarget();
    const prevColor = renderer.getClearColor(_clearColor);
    const prevAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    for (const rt of [...this._irr, ...this._dep]) {
      renderer.setRenderTarget(rt);
      renderer.clear(true, false, false);
    }
    renderer.setRenderTarget(prev);
    renderer.setClearColor(prevColor, prevAlpha);
    this.uniforms.ddgiIrradiance.value = this._irr[this._cur].texture;
    this.uniforms.ddgiDepth.value = this._dep[this._cur].texture;
  }

  _syncLights() {
    let count = 0;
    for (const light of this.lights) {
      if (light.visible === false || !(light.intensity > 0)) continue;
      if (count >= MAX_LIGHTS) {
        if (!this._warnedLights) console.warn(`DdgiProbeVolume: only the first ${MAX_LIGHTS} visible lights are traced; extra lights are ignored`);
        this._warnedLights = true;
        break;
      }
      if (light.isObject3D) _p.setFromMatrixPosition(light.matrixWorld);
      else _p.copy(light.position);
      this._lightPos[count].copy(_p);
      const c = light.color;
      this._lightColor[count].set(c.r, c.g, c.b).multiplyScalar(light.intensity);
      count++;
    }
    this.traceMaterial.uniforms.uLightCount.value = count;
    this.traceMaterial.uniforms.uEnergy.value = this.energyConservation;
    this.irradianceMaterial.uniforms.uHysteresis.value = this.hysteresis;
    this.irradianceMaterial.uniforms.uChangeThreshold.value = this.changeThreshold;
    this.depthMaterial.uniforms.uHysteresis.value = this.hysteresis;
  }

  _randomRotation() {
    // Uniform random rotation (Shoemake) from the injected rng.
    const u1 = this.rng(), u2 = this.rng() * Math.PI * 2, u3 = this.rng() * Math.PI * 2;
    const a = Math.sqrt(1 - u1), b = Math.sqrt(u1);
    _q.set(a * Math.sin(u2), a * Math.cos(u2), b * Math.sin(u3), b * Math.cos(u3));
    this._rayRotation.setFromMatrix4(_m4.makeRotationFromQuaternion(_q));
  }
}

/**
 * Adds DDGI indirect diffuse to a `MeshStandardMaterial` / `MeshPhysicalMaterial` via `onBeforeCompile`:
 * `irradiance += PI * intensity * ddgiSampleIrradiance(worldPos, worldNormal, viewDir)` before three's indirect
 * diffuse term, so the probe field replaces ambient light for that material.
 */
export function patchDdgiMaterial(material, volume, { intensity = 1 } = {}) {
  if (material.userData.threeADdgi) return material;
  material.userData.threeADdgi = true;
  const uniforms = { ...volume.uniforms, ddgiIntensity: { value: intensity } };
  material.userData.ddgiUniforms = uniforms;
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey?.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${DDGI_GLSL}\nuniform float ddgiIntensity;`)
      .replace(
        "#include <lights_fragment_maps>",
        `#include <lights_fragment_maps>
        {
          vec3 ddgiWorldN = inverseTransformDirection(normal, viewMatrix);
          vec3 ddgiWorldP = transpose(mat3(viewMatrix)) * (-vViewPosition - viewMatrix[3].xyz);
          irradiance += PI * ddgiIntensity * ddgiSampleIrradiance(ddgiWorldP, ddgiWorldN, normalize(cameraPosition - ddgiWorldP));
        }`,
      );
  };
  material.customProgramCacheKey = () => (prevKey ? prevKey() : "") + "+3addgi";
  material.needsUpdate = true;
  return material;
}
