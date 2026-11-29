// Wave-based procedural texturing of extremely deformable surfaces (onBeforeCompile material patch).
// Implements: Kalinov, Ly, Hafner, Wojtan, "Physics-Inspired Procedural Texturing of Extremely Deformable
// Surfaces", ACM Transactions on Graphics 45(4), SIGGRAPH 2026, doi:10.1145/3811353.
// Ported from the authors' GLSL (res/shaders/directional/cloud_offset.tes = spectrum rescaling,
// cloud_subdivision.tes = isotropy-preserving angular refinement) at
// https://git.ista.ac.at/wojtan-group/aleksei-kalinov/stdf_wavetextures — MIT License,
// Copyright 2026 Aleksei Kalinov, Mickaël Ly, Christian Hafner, Chris Wojtan.
//
// The texture is a sum of 1D value-noise waves over a fan of uv-space directions and a geometric ladder of
// wavenumbers (base 1.5). The only deformation input is the inverse metric I⁻¹ = U(EᵀE)⁻¹Uᵀ of the uv→world map
// (supplemental A.1), either computed per fragment from screen-space derivatives (no CPU work, no history) or
// interpolated from a per-vertex `waveScale` attribute built by `WaveSurfaceMetric`. For each wave direction v the
// world-space wavenumber is |k|·√⟨v, I⁻¹v⟩, and the amplitude envelope is a fixed band around world wavenumber 1,
// so the world-space spectrum is invariant under stretching ("spectrum rescaling"). The isotropy-preserving variant
// additionally refines the direction fan where the angular rate of change τ = √det I⁻¹ / ⟨v, I⁻¹v⟩ (supplemental A.2)
// compresses directions, so that the world-space direction distribution stays uniform. The plain uv-advected
// baseline (`mode: "advect"`) uses the identity inverse metric and stretches with the surface.
import * as THREE from "three";

const WAVE_COMMON_GLSL = /* glsl */ `
#define WAVE_LOG2_15 0.58496250072
#define WAVE_PI 3.1415926
uniform float uWaveFreq;       // base wavenumber in uv space (paper default 20)
uniform float uWaveRestScale;  // world length per uv unit at rest (normalises I⁻¹ to the identity at rest)
uniform float uWaveSampleBase; // base power s of the wavenumber ladder (paper 1.5)
uniform float uWaveOctaves;    // octaves per direction (paper 11)

// Cell hash: the authors' pcg_hash (their sin-based hash1 loses uniformity under low-precision sin).
uint wavePcg(uint x) {
  uint state = x * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
float waveHash1(float p) { return float(wavePcg(uint(int(p) + 0x40000000)) & 0xFFFFFFu) * (1.0 / 16777216.0); }

float waveValueNoise(float p) {
  float cell = floor(p);
  float sub = p - cell;
  float u = sub * sub * sub * (sub * (sub * 6.0 - 15.0) + 10.0);
  float a = waveHash1(cell);
  float b = waveHash1(cell + 1.0);
  return (1.0 - u) * a + u * b;
}

// Amplitude envelope: tent in log world-wavenumber space, peaked at world wavenumber 1, band-limited to ±3.5·log(s).
float waveEnvelope(float l, float wsdirLen) {
  float wsLen = l * wsdirLen;
  float amp = wsLen;
  if (amp > 1.0) amp = 1.0 / wsLen;
  float band = abs(log2(wsLen)) / WAVE_LOG2_15;
  amp *= 1.0 - smoothstep(0.5, 1.0, band / 3.5);
  return amp;
}

const float kWavePhases[128] = float[128](
  92.36, 64.95, 79.90, 19.22, 76.50, 97.16, 86.75, 09.08, 59.94, 40.18,
  13.16, 29.09, 95.50, 78.84, 05.05, 15.17, 02.49, 48.14, 16.41, 73.98,
  09.95, 67.88, 71.51, 29.39, 74.77, 73.12, 90.58, 23.74, 06.54, 86.22,
  20.89, 63.82, 98.49, 09.23, 24.84, 51.27, 58.22, 67.40, 38.11, 95.60,
  03.49, 71.61, 45.35, 52.26, 52.73, 79.35, 78.51, 60.99, 83.51, 01.76,
  78.11, 24.48, 87.66, 59.13, 85.19, 16.20, 94.24, 71.72, 51.67, 89.72,
  38.35, 37.91, 95.92, 90.70, 58.48, 94.86, 19.81, 35.64, 29.44, 23.84,
  81.12, 07.30, 59.19, 27.43, 56.08, 79.37, 26.51, 39.64, 30.96, 02.01,
  59.51, 29.87, 63.85, 02.27, 19.92, 09.90, 63.83, 96.06, 52.53, 94.16,
  97.41, 68.50, 77.71, 45.83, 02.80, 20.98, 94.65, 88.91, 34.86, 05.29,
  87.95, 68.97, 79.02, 20.01, 72.67, 32.80, 23.53, 28.01, 34.07, 10.06,
  08.20, 51.21, 41.09, 77.79, 33.69, 77.82, 08.87, 21.80, 27.94, 22.77,
  89.52, 20.71, 81.93, 96.39, 63.86, 13.14, 19.68, 60.24
);

// Sum of the wavenumber ladder along one direction: octaves start where l·wsdirLen = s^-3.5 so the world band is fixed.
void waveLadder(vec2 dir, vec2 uv, float wsdirLen, float blend, int phaseBase, int phaseStep, inout float rz, inout float totalAmp) {
  float logBase = log2(uWaveSampleBase);
  int back = int(-3.5 - log2(wsdirLen) / logBase);
  int front = back + int(uWaveOctaves);
  float l = pow(uWaveSampleBase, float(back));
  float samp = dot(dir * l, uv);
  for (int i = back; i < front; i++) {
    float phase = kWavePhases[((phaseBase + i * phaseStep) % 128 + 128) % 128];
    float amp = waveEnvelope(l, wsdirLen) * blend;
    float wave = 2.0 * waveValueNoise(samp + phase) - 1.0;
    rz += wave * amp;
    totalAmp += amp;
    l *= uWaveSampleBase;
    samp *= uWaveSampleBase;
  }
}

// Spectrum rescaling (cloud_offset.tes offsetMap): fixed fan of WAVE_DIRS directions over the half circle.
float waveOffsetSpectrum(vec2 uv, mat2 invMetric) {
  uv *= uWaveFreq;
  float rz = 0.0;
  float totalAmp = 0.0;
  for (int dirI = 0; dirI < WAVE_DIRS; dirI++) {
    float angle = WAVE_PI / float(WAVE_DIRS) * float(dirI);
    vec2 dir = vec2(cos(angle), sin(angle));
    float wsdirLen = sqrt(max(dot(dir, invMetric * dir), 1e-12));
    waveLadder(dir, uv, wsdirLen, 1.0 / wsdirLen, dirI * 70, 1, rz, totalAmp);
  }
  return rz / max(totalAmp, 0.00001);
}

// --- isotropy-preserving refinement (cloud_subdivision.tes) ---
const int kWaveLevels = 20;
vec3 gWaveLevels[20];

// Eigenvalues (first column) and one eigenvector (second column) of a symmetric 2×2 matrix.
mat2 waveSvd2x2(mat2 A) {
  float threshold = 1e-5;
  float tr = A[0][0] + A[1][1];
  float det = A[0][0] * A[1][1] - A[1][0] * A[0][1];
  float disc = sqrt(max(tr * tr - 4.0 * det, 0.0));
  float l1 = 0.5 * (tr - disc);
  float l2 = 0.5 * (tr + disc);
  mat2 M = mat2(A[0][0] - l1, A[0][1], A[1][0], A[1][1] - l1);
  float d1 = M[0][0] * M[0][0] + M[1][0] * M[1][0];
  float d2 = M[0][1] * M[0][1] + M[1][1] * M[1][1];
  vec2 eigen;
  if (d1 < threshold && d2 < threshold) eigen = vec2(1.0, 0.0);
  else if (d1 < d2) eigen = vec2(-M[1][1], M[0][1]);
  else eigen = vec2(-M[1][0], M[0][0]);
  return mat2(l1, l2, eigen);
}

// Angular sector where ⟨v, I⁻¹v⟩ < k (supplemental A.3); caller guarantees λ1 < k < λ2.
vec2 waveBoundingAngles(mat2 invMetric, mat2 eigen, float k, float detF) {
  vec2 u1 = eigen[1];
  vec2 u2 = vec2(-u1[1], u1[0]);
  float l1 = sqrt(k - eigen[0][0]);
  float l2 = sqrt(eigen[0][1] - k);
  vec2 z1 = l2 * u1 + l1 * u2;
  vec2 z2 = l2 * u1 - l1 * u2;
  vec2 Jz1 = vec2(-z1[1], z1[0]);
  float s = sign(-detF * dot(z1, invMetric * Jz1));
  vec2 angles = vec2(atan(z1[1], z1[0]), atan(z2[1], z2[0]));
  if (s < 0.0) { float t = angles[1]; angles[1] = angles[0]; angles[0] = t; }
  angles[1] -= floor((angles[1] - angles[0]) / WAVE_PI) * WAVE_PI;
  return angles;
}

void waveGenerateLevels(mat2 invMetric, float numDirs) {
  mat2 eigen = waveSvd2x2(invMetric);
  vec2 vals = eigen[0];
  float detF = sqrt(max(invMetric[0][0] * invMetric[1][1] - invMetric[1][0] * invMetric[0][1], 0.0));
  for (int level = 0; level < kWaveLevels; level++) {
    float l = float(level);
    float stretchFactor = pow(2.0, l - 0.5) / numDirs;
    float k = detF / stretchFactor;
    float offset = WAVE_PI / pow(2.0, l - 1.0);
    float startAngle = offset / 2.0;
    float numSamples;
    if (k < vals[0]) {
      numSamples = 0.0;
    } else if (k > vals[1]) {
      numSamples = max(1.0, pow(2.0, l - 1.0));
    } else {
      vec2 angles = waveBoundingAngles(invMetric, eigen, k, detF);
      float minSample = ceil(angles[0] / offset - 0.5);
      float maxSample = floor(angles[1] / offset - 0.5);
      startAngle += offset * minSample;
      numSamples = maxSample - minSample + 1.0;
    }
    gWaveLevels[level] = vec3(startAngle, numSamples, 0.0);
  }
  int nextLevel = kWaveLevels;
  for (int level = kWaveLevels - 1; level >= 0; level--) {
    gWaveLevels[level][2] = float(nextLevel) + 0.5;
    if (gWaveLevels[level][1] > 0.0) nextLevel = level;
  }
}

float waveOffsetIsotropy(vec2 uv, mat2 invMetric) {
  uv *= uWaveFreq;
  float numDirs = float(WAVE_DIRS);
  float det = sqrt(max(invMetric[0][0] * invMetric[1][1] - invMetric[1][0] * invMetric[0][1], 1e-12));
  waveGenerateLevels(invMetric, numDirs);
  float rz = 0.0;
  float totalAmp = 0.0;
  for (int level = 0; level < kWaveLevels; level = int(gWaveLevels[level][2])) {
    float lf = float(level);
    float offset = WAVE_PI / pow(2.0, lf - 1.0);
    float startAngle = gWaveLevels[level][0];
    float numSamples = gWaveLevels[level][1];
    for (int iter = 0; iter < 2; ++iter) {
      for (float sampleNum = 0.0; sampleNum < numSamples; sampleNum += 1.0) {
        float angle = startAngle + sampleNum * offset;
        int angleId = int(mod(float(int(angle / offset)), pow(2.0, lf)));
        vec2 dir = vec2(cos(angle), sin(angle));
        float wsdirLenSq = max(dot(dir, invMetric * dir), 1e-12);
        float wsdirLen = sqrt(wsdirLenSq);
        // Ray amplitude: fades out when the target level L = log2(τ n) drops below ℓ - 1/2 (τ = det/⟨v,I⁻¹v⟩).
        float blend = 3.414213 - 2.414213 * wsdirLenSq * pow(2.0, lf) / det / numDirs;
        blend = clamp(blend, 0.0, 1.0);
        if (dir[1] < 0.0) blend = 0.0;
        if (blend > 0.0) waveLadder(dir, uv, wsdirLen, blend, level * 37 + angleId * 13, 1, rz, totalAmp);
      }
      startAngle += WAVE_PI;
    }
  }
  return rz / max(totalAmp, 0.00001);
}

float waveOffset(vec2 uv, mat2 invMetric) {
#if WAVE_MODE == 2
  return waveOffsetIsotropy(uv, invMetric);
#elif WAVE_MODE == 1
  return waveOffsetSpectrum(uv, invMetric);
#else
  return waveOffsetSpectrum(uv, mat2(1.0, 0.0, 0.0, 1.0));
#endif
}
`;

/** GLSL of the wave texture (`waveOffset(uv, invMetric)`), exported for standalone ShaderMaterials / tests. */
export const WAVE_TEXTURE_GLSL = WAVE_COMMON_GLSL;

const WAVE_FRAGMENT_PARS = /* glsl */ `
varying vec2 vWaveUv;
varying vec3 vWaveWorldPos;
varying vec4 vWaveScale;
uniform vec3 uWaveColorA, uWaveColorB, uWaveEmissive;
uniform float uWaveEmissivePower, uWaveRoughnessA, uWaveRoughnessB, uWaveBump, uWaveContrast;
${WAVE_COMMON_GLSL}
// Inverse metric of the uv→world map from screen-space derivatives: A = [q0 q1]·[st0 st1]⁻¹, I⁻¹ = (AᵀA)⁻¹.
mat2 waveInverseMetricFromDerivatives() {
  vec3 q0 = dFdx(vWaveWorldPos), q1 = dFdy(vWaveWorldPos);
  vec2 st0 = dFdx(vWaveUv), st1 = dFdy(vWaveUv);
  float d = st0.x * st1.y - st1.x * st0.y;
  if (abs(d) < 1e-20) return mat2(1.0, 0.0, 0.0, 1.0);
  float inv = 1.0 / d;
  vec3 Au = (q0 * st1.y - q1 * st0.y) * inv;
  vec3 Av = (q1 * st0.x - q0 * st1.x) * inv;
  float g00 = dot(Au, Au), g01 = dot(Au, Av), g11 = dot(Av, Av);
  float gd = max(g00 * g11 - g01 * g01, 1e-20);
  return mat2(g11, -g01, -g01, g00) / gd;
}
`;

const WAVE_FRAGMENT_MAIN = /* glsl */ `
{
#if WAVE_METRIC_ATTR
  mat2 wim = mat2(vWaveScale.x, vWaveScale.y, vWaveScale.y, vWaveScale.z);
#else
  mat2 wim = waveInverseMetricFromDerivatives();
#endif
  float rs = uWaveRestScale * uWaveRestScale;
  wim *= rs;
  float wo = waveOffset(vWaveUv, wim);
  float wt = clamp(wo * uWaveContrast + 0.5, 0.0, 1.0);
  diffuseColor.rgb *= mix(uWaveColorA, uWaveColorB, wt);
  gWaveT = wt;
}
`;

/**
 * Builds and maintains the per-vertex inverse metric attribute `waveScale` = (I⁻¹₀₀, I⁻¹₀₁, I⁻¹₁₁, 1) of a deforming
 * geometry (uv = material coordinates, positions = current world-scale positions), averaged over incident faces.
 * Allocation-free after construction: call `update()` whenever positions change.
 */
export class WaveSurfaceMetric {
  constructor(geometry) {
    this.geometry = geometry;
    const n = geometry.attributes.position.count;
    this.attribute = new THREE.BufferAttribute(new Float32Array(n * 4), 4);
    this.attribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("waveScale", this.attribute);
    this._count = new Float32Array(n);
    this.update();
  }

  update() {
    const g = this.geometry;
    const pos = g.attributes.position.array;
    const uv = g.attributes.uv.array;
    const idx = g.index ? g.index.array : null;
    const triCount = idx ? idx.length / 3 : pos.length / 9;
    const out = this.attribute.array;
    const cnt = this._count;
    out.fill(0);
    cnt.fill(0);
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx[t * 3] : t * 3, i1 = idx ? idx[t * 3 + 1] : t * 3 + 1, i2 = idx ? idx[t * 3 + 2] : t * 3 + 2;
      const ex = pos[i1 * 3] - pos[i0 * 3], ey = pos[i1 * 3 + 1] - pos[i0 * 3 + 1], ez = pos[i1 * 3 + 2] - pos[i0 * 3 + 2];
      const fx = pos[i2 * 3] - pos[i0 * 3], fy = pos[i2 * 3 + 1] - pos[i0 * 3 + 1], fz = pos[i2 * 3 + 2] - pos[i0 * 3 + 2];
      const u1 = uv[i1 * 2] - uv[i0 * 2], v1 = uv[i1 * 2 + 1] - uv[i0 * 2 + 1];
      const u2 = uv[i2 * 2] - uv[i0 * 2], v2 = uv[i2 * 2 + 1] - uv[i0 * 2 + 1];
      // I⁻¹ = U (EᵀE)⁻¹ Uᵀ with U = [u1 u2; v1 v2], E = [e f].
      const ee = ex * ex + ey * ey + ez * ez, ef = ex * fx + ey * fy + ez * fz, ff = fx * fx + fy * fy + fz * fz;
      const det = ee * ff - ef * ef;
      if (det < 1e-24) continue;
      const a = ff / det, b = -ef / det, c = ee / det; // (EᵀE)⁻¹
      const m00 = u1 * (a * u1 + b * u2) + u2 * (b * u1 + c * u2);
      const m01 = u1 * (a * v1 + b * v2) + u2 * (b * v1 + c * v2);
      const m11 = v1 * (a * v1 + b * v2) + v2 * (b * v1 + c * v2);
      out[i0 * 4] += m00; out[i0 * 4 + 1] += m01; out[i0 * 4 + 2] += m11; cnt[i0]++;
      out[i1 * 4] += m00; out[i1 * 4 + 1] += m01; out[i1 * 4 + 2] += m11; cnt[i1]++;
      out[i2 * 4] += m00; out[i2 * 4 + 1] += m01; out[i2 * 4 + 2] += m11; cnt[i2]++;
    }
    for (let i = 0; i < cnt.length; i++) {
      const k = cnt[i] > 0 ? 1 / cnt[i] : 0;
      out[i * 4] *= k; out[i * 4 + 1] *= k; out[i * 4 + 2] *= k;
      out[i * 4 + 3] = 1;
      if (cnt[i] === 0) { out[i * 4] = 1; out[i * 4 + 2] = 1; }
    }
    this.attribute.needsUpdate = true;
  }
}

/** Uniforms for `patchDeformableWaveTexture`. */
export function makeWaveTextureUniforms({
  frequency = 20,
  restScale = 1,
  sampleBase = 1.5,
  octaves = 11,
  colorA = 0x1c0a04,
  colorB = 0xc8a070,
  emissive = 0x000000,
  emissivePower = 3,
  contrast = 6,
  roughnessA = 0.9,
  roughnessB = 0.4,
  bump = 0,
} = {}) {
  return {
    uWaveFreq: { value: frequency },
    uWaveRestScale: { value: restScale },
    uWaveSampleBase: { value: sampleBase },
    uWaveOctaves: { value: octaves },
    uWaveColorA: { value: new THREE.Color(colorA) },
    uWaveColorB: { value: new THREE.Color(colorB) },
    uWaveEmissive: { value: new THREE.Color(emissive) },
    uWaveEmissivePower: { value: emissivePower },
    uWaveContrast: { value: contrast },
    uWaveRoughnessA: { value: roughnessA },
    uWaveRoughnessB: { value: roughnessB },
    uWaveBump: { value: bump },
  };
}

/**
 * Patches any three material with `map_fragment` (MeshStandard/Physical/Basic/Lambert...) so its albedo (and, for
 * PBR materials, roughness + emissive) is driven by the wave texture. Options: `mode` ("spectrum" | "isotropy" |
 * "advect" baseline), `directions` (fan size, paper 64), `metric` ("derivative" | "attribute" — the latter reads the
 * `waveScale` attribute built by `WaveSurfaceMetric`), plus every `makeWaveTextureUniforms` option. Returns the
 * uniform set (also stored on `material.userData.waveUniforms`).
 */
export function patchDeformableWaveTexture(material, opts = {}) {
  if (material.userData.threeAWave) return material.userData.waveUniforms;
  const { mode = "spectrum", directions = 64, metric = "derivative", ...uniformOpts } = opts;
  const uniforms = makeWaveTextureUniforms(uniformOpts);
  material.userData.threeAWave = true;
  material.userData.waveUniforms = uniforms;
  const modeId = mode === "isotropy" ? 2 : mode === "spectrum" ? 1 : 0;
  const attr = metric === "attribute" ? 1 : 0;
  const defines = `#define WAVE_MODE ${modeId}\n#define WAVE_DIRS ${directions | 0}\n#define WAVE_METRIC_ATTR ${attr}\n`;
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey?.bind(material);
  material.onBeforeCompile = (sh, r) => {
    prev?.call(material, sh, r);
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
${defines}
varying vec2 vWaveUv;
varying vec3 vWaveWorldPos;
varying vec4 vWaveScale;
#if WAVE_METRIC_ATTR
attribute vec4 waveScale;
#endif`,
      )
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
vWaveUv = uv;
#if WAVE_METRIC_ATTR
vWaveScale = waveScale;
#else
vWaveScale = vec4(1.0, 0.0, 1.0, 1.0);
#endif
{ vec4 wwp = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  wwp = instanceMatrix * wwp;
#endif
  vWaveWorldPos = ( modelMatrix * wwp ).xyz; }`,
      );
    let fs = sh.fragmentShader
      .replace("#include <common>", "#include <common>\n" + defines + WAVE_FRAGMENT_PARS + "\nfloat gWaveT;")
      .replace("#include <map_fragment>", "#include <map_fragment>\n" + WAVE_FRAGMENT_MAIN);
    fs = fs.replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor *= mix(uWaveRoughnessA, uWaveRoughnessB, gWaveT);");
    fs = fs.replace(
      "#include <normal_fragment_maps>",
      `#include <normal_fragment_maps>
if (uWaveBump > 0.0) {
  vec3 wq0 = dFdx(-vViewPosition), wq1 = dFdy(-vViewPosition);
  float wdx = dFdx(gWaveT), wdy = dFdy(gWaveT);
  vec3 wn = normalize(normal);
  vec3 wR1 = cross(wq1, wn), wR2 = cross(wn, wq0);
  float wdet = dot(wq0, wR1);
  vec3 wgrad = sign(wdet) * (wdx * wR1 + wdy * wR2);
  normal = normalize(abs(wdet) * wn - uWaveBump * wgrad);
}`,
    );
    fs = fs.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += uWaveEmissive * pow(gWaveT, uWaveEmissivePower);");
    sh.fragmentShader = fs;
  };
  material.customProgramCacheKey = () => (prevKey ? prevKey() : "") + `+3awave-${modeId}-${directions | 0}-${attr}`;
  material.needsUpdate = true;
  return uniforms;
}

const _dp = new THREE.Vector3();

/**
 * Demo deformer for extreme stretching of a (plane) geometry: "putty" pulls the sheet along +x with a smooth
 * stretch profile (up to `maxStretch`× at the free end), "lava" shears/accelerates it downhill with a sag, "sludge"
 * pours it through a narrowing, "uniform" is a pure affine x-stretch (for measurements). Rest positions are captured
 * once; `update(t)` rewrites the position attribute
 * (allocation-free) and refreshes an optional `WaveSurfaceMetric`. `stretch(t)` returns the current peak stretch.
 */
export class StretchDeformer {
  constructor(geometry, { kind = "putty", maxStretch = 12, period = 8, metric = null } = {}) {
    this.geometry = geometry;
    this.kind = kind;
    this.maxStretch = maxStretch;
    this.period = period;
    this.metric = metric;
    this.rest = Float32Array.from(geometry.attributes.position.array);
    this.box = new THREE.Box3().setFromBufferAttribute(geometry.attributes.position);
  }

  /** Peak stretch factor at time t (ping-pong between 1 and `maxStretch`). */
  stretch(t) {
    const ph = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / this.period);
    return 1 + (this.maxStretch - 1) * ph;
  }

  /** Writes the deformed positions for stretch factor `k` (use `stretch(t)` for the animated amount). */
  apply(k) {
    const pos = this.geometry.attributes.position.array;
    const rest = this.rest;
    const x0 = this.box.min.x, x1 = this.box.max.x, w = Math.max(x1 - x0, 1e-6);
    const z0 = this.box.min.z, d = Math.max(this.box.max.z - z0, 1e-6);
    for (let i = 0; i < rest.length; i += 3) {
      const rx = rest[i], ry = rest[i + 1], rz = rest[i + 2];
      const s = (rx - x0) / w;
      const q = (rz - z0) / d;
      if (this.kind === "uniform") {
        _dp.set(x0 + s * w * k, ry, rz);
      } else if (this.kind === "lava") {
        // Downhill flow: displacement grows with the square of the flow coordinate; parabolic (Poiseuille-like) channel
        // profile, faster in the centre and smooth across it.
        const chan = 1 - 0.6 * (2 * q - 1) * (2 * q - 1);
        const ds = s * s * (k - 1) * chan;
        _dp.set(x0 + (s + ds) * w, ry - 0.08 * ds * w, rz + 0.15 * (k - 1) * (q - 0.5) * s * s * d);
      } else if (this.kind === "sludge") {
        // Pour through a narrowing: x stretches, z contracts to conserve area.
        const f = 1 + (k - 1) * s * s;
        _dp.set(x0 + (s * (1 + (k - 1) * s * s * 0.5)) * w, ry - 0.05 * (f - 1) * w, z0 + d * 0.5 + (q - 0.5) * d / Math.sqrt(f));
      } else {
        // Putty: smooth pull, stretch rate smoothstep(s) scaled so the far end reaches k.
        const ss = s * s * (3 - 2 * s);
        const integ = s + (k - 1) * (s * s * s - 0.5 * s * s * s * s); // ∫ (1 + (k-1)·ss) ds
        _dp.set(x0 + integ * w, ry - 0.03 * (k - 1) * ss * w, rz);
      }
      pos[i] = _dp.x; pos[i + 1] = _dp.y; pos[i + 2] = _dp.z;
    }
    this.geometry.attributes.position.needsUpdate = true;
    this._recomputeNormals();
    this.geometry.computeBoundingSphere(); // reuses the existing Sphere after the first call
    this.metric?.update();
  }

  /** Area-weighted vertex normals written into the existing `normal` attribute (no allocation). */
  _recomputeNormals() {
    const g = this.geometry;
    const pos = g.attributes.position.array;
    const nAttr = g.attributes.normal;
    const nrm = nAttr.array;
    const idx = g.index ? g.index.array : null;
    const triCount = idx ? idx.length / 3 : pos.length / 9;
    nrm.fill(0);
    for (let t = 0; t < triCount; t++) {
      const a = (idx ? idx[t * 3] : t * 3) * 3, b = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3, c = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;
      const ex = pos[b] - pos[a], ey = pos[b + 1] - pos[a + 1], ez = pos[b + 2] - pos[a + 2];
      const fx = pos[c] - pos[a], fy = pos[c + 1] - pos[a + 1], fz = pos[c + 2] - pos[a + 2];
      const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
      nrm[a] += nx; nrm[a + 1] += ny; nrm[a + 2] += nz;
      nrm[b] += nx; nrm[b + 1] += ny; nrm[b + 2] += nz;
      nrm[c] += nx; nrm[c + 1] += ny; nrm[c + 2] += nz;
    }
    for (let i = 0; i < nrm.length; i += 3) {
      const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]);
      if (l > 0) { nrm[i] /= l; nrm[i + 1] /= l; nrm[i + 2] /= l; }
    }
    nAttr.needsUpdate = true;
  }

  update(t) {
    this.apply(this.stretch(t));
  }
}
