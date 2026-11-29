// Game participating-media ray marcher (smoke plumes, fog banks, clouds): box-proxy mesh + ShaderMaterial that
// marches the view ray between box entry/exit (optionally stopped by a scene depth texture), with density from an
// animated procedural fbm, a `THREE.Data3DTexture`, or a played-back sequence of baked density frames (linear
// blend between consecutive frames). Single scattering from a directional light (+ up to 4 point lights),
// Henyey-Greenstein phase, ambient term, per-pixel jittered stratified steps.
//
// Transmittance / MIS-weight estimation implements:
//   C. Peters. "Jackknife Transmittance and MIS Weight Estimation". ACM TOG 44(6) (SIGGRAPH Asia), 2025.
//   https://doi.org/10.1145/3763273
// Every transmittance (view-ray prefix, light rays) is estimated either "naive" - exp(-tau) of one jittered
// ray-marching optical-depth estimate with N samples - or "jackknife": two independent estimates with N/2 samples
// each (equal sample cost) combined by the UMVU estimator for normally distributed optical depth,
// T = exp(-(tau0 + tau1) / 2) cos(|tau0 - tau1| / 2) = Re exp(-(m + i d/2)). Point lights use MIS between
// ray-marched free-flight sampling and equiangular sampling whose weight kappa T / (kappa T + p_equi) is estimated
// with the same complex-argument (jackknife) rule. Optical-depth samples on light rays follow the paper's
// variance-aware importance sampling: per-brick control variate (minimum) integrated exactly, samples distributed
// along the ray proportionally to the brick's sqrt second moment of (extinction - minimum).
// Formulas follow the paper and its reference code `src/shaders/volume_utilities.glsl`
// (https://github.com/MomentsInGraphics/path_tracer/tree/jackknife, BSD 3-Clause, Copyright (c) 2025 Christoph
// Peters, TU Delft); this is a WebGL2 reimplementation, not a copy.
import * as THREE from "three";

const MAX_POINT_LIGHTS = 4;
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _size = new THREE.Vector2();

/** Naive (biased by Jensen's inequality) transmittance estimate `exp(-tau)`. */
export function naiveTransmittance(tau) {
  return Math.exp(-tau);
}

/**
 * Jackknife / UMVU transmittance from two independent optical-depth estimates (Peters 2025):
 * `exp(-(tau0 + tau1) / 2) * cos(|tau0 - tau1| / 2)`. Unbiased when the estimates are normally distributed.
 */
export function jackknifeTransmittance(tau0, tau1) {
  return Math.cos(0.5 * Math.abs(tau0 - tau1)) * Math.exp(-0.5 * (tau0 + tau1));
}

/** Naive estimate of the MIS weight `(numX T + numY) / (denX T + denY)` with `T = exp(-tau)`. */
export function naiveMisWeight(tau, numX, numY, denX, denY) {
  const t = Math.exp(-tau);
  return (numX * t + numY) / (denX * t + denY);
}

/**
 * Jackknife estimate of `(numX T + numY) / (denX T + denY)`: the real part of the rational function evaluated at
 * the complex transmittance `exp(-m) (cos s + i sin s)`, `m = (tau0 + tau1) / 2`, `s = |tau0 - tau1| / 2`.
 */
export function jackknifeMisWeight(tau0, tau1, numX, numY, denX, denY) {
  const t = Math.exp(-0.5 * (tau0 + tau1));
  const s = 0.5 * Math.abs(tau0 - tau1);
  const ct = Math.cos(s) * t, st = Math.sin(s) * t;
  const nr = numX * ct + numY, ni = numX * st;
  const dr = denX * ct + denY, di = denX * st;
  return (nr * dr + ni * di) / (dr * dr + di * di);
}

/**
 * Per-segment statistics for variance-aware sampling along a 1D ray `[0, tMax]` split into `segmentCount` equal
 * segments: `control` = minimum extinction, `importance` = sqrt of the mean squared `(extinction - minimum)`,
 * from `probes` dense probes per segment (the 1D analogue of the paper's brick grids).
 */
export function buildVarianceAwareSegments(densityAt, tMax, segmentCount = 8, probes = 32) {
  const edges = new Float64Array(segmentCount + 1);
  const importance = new Float64Array(segmentCount);
  const control = new Float64Array(segmentCount);
  for (let s = 0; s <= segmentCount; s++) edges[s] = (tMax * s) / segmentCount;
  for (let s = 0; s < segmentCount; s++) {
    let mn = Infinity;
    const a = edges[s], b = edges[s + 1];
    for (let k = 0; k <= probes; k++) mn = Math.min(mn, densityAt(a + ((b - a) * k) / probes));
    let m2 = 0;
    for (let k = 0; k <= probes; k++) m2 += (densityAt(a + ((b - a) * k) / probes) - mn) ** 2;
    control[s] = mn;
    importance[s] = Math.sqrt(m2 / (probes + 1));
  }
  return { edges, importance, control };
}

/**
 * Ray-marching optical-depth estimates along `[0, tMax]`: `estimates` (1 or 2) independent estimates with
 * `samplesPerEstimate` jittered stratified samples each. With `segments` (from `buildVarianceAwareSegments`)
 * samples are stratified in the importance CDF and the per-segment control is integrated exactly
 * (variance-aware importance sampling); otherwise strata are equidistant. Writes `out[0..estimates)`.
 */
export function estimateOpticalDepths1D(densityAt, tMax, samplesPerEstimate, estimates = 1, rng = Math.random, out = new Float64Array(2), segments = null) {
  const n = Math.max(1, samplesPerEstimate | 0);
  out[0] = out[1] = 0;
  if (!segments) {
    const h = tMax / n;
    for (let e = 0; e < estimates; e++) {
      let tau = 0;
      for (let i = 0; i < n; i++) tau += densityAt((i + rng()) * h) * h;
      out[e] = tau;
    }
    return out;
  }
  const { edges, importance, control } = segments;
  let total = 0, ctrl = 0;
  for (let s = 0; s < importance.length; s++) {
    total += (edges[s + 1] - edges[s]) * importance[s];
    ctrl += (edges[s + 1] - edges[s]) * control[s];
  }
  for (let e = 0; e < estimates; e++) {
    let tau = ctrl;
    if (total > 0) {
      const step = total / n;
      let s = 0, C = 0;
      for (let i = 0; i < n; i++) {
        const target = (i + rng()) * step;
        while (s < importance.length - 1 && C + (edges[s + 1] - edges[s]) * importance[s] <= target) {
          C += (edges[s + 1] - edges[s]) * importance[s];
          s++;
        }
        const w = importance[s];
        if (w <= 0) continue;
        const t = edges[s] + (target - C) / w;
        tau += ((densityAt(t) - control[s]) / w) * step;
      }
    }
    out[e] = tau;
  }
  return out;
}

const _taus = new Float64Array(2);
/**
 * Transmittance estimate along `[0, tMax]` at a fixed total of `sampleCount` density samples:
 * "naive" = exp(-tau) of one estimate with all samples, "jackknife" = two estimates with half the samples each.
 */
export function estimateTransmittance1D(densityAt, tMax, sampleCount, estimator = "jackknife", rng = Math.random, segments = null) {
  if (estimator === "jackknife") {
    estimateOpticalDepths1D(densityAt, tMax, sampleCount >> 1, 2, rng, _taus, segments);
    return jackknifeTransmittance(_taus[0], _taus[1]);
  }
  estimateOpticalDepths1D(densityAt, tMax, sampleCount, 1, rng, _taus, segments);
  return naiveTransmittance(_taus[0]);
}

/**
 * Per-brick statistics of a scalar volume (x fastest) for variance-aware sampling: RGBA float per brick =
 * (min, sqrt mean (v - min)^2, max, 0) over the brick's voxels plus a 1-voxel apron (trilinear support).
 */
export function computeBrickStatistics(data, dims, brickSize = 4, scale = 1) {
  const [nx, ny, nz] = dims;
  const bx = Math.ceil(nx / brickSize), by = Math.ceil(ny / brickSize), bz = Math.ceil(nz / brickSize);
  const out = new Float32Array(bx * by * bz * 4);
  for (let k = 0; k < bz; k++)
    for (let j = 0; j < by; j++)
      for (let i = 0; i < bx; i++) {
        const x0 = Math.max(0, i * brickSize - 1), x1 = Math.min(nx - 1, (i + 1) * brickSize);
        const y0 = Math.max(0, j * brickSize - 1), y1 = Math.min(ny - 1, (j + 1) * brickSize);
        const z0 = Math.max(0, k * brickSize - 1), z1 = Math.min(nz - 1, (k + 1) * brickSize);
        let mn = Infinity, mx = -Infinity;
        for (let z = z0; z <= z1; z++)
          for (let y = y0; y <= y1; y++)
            for (let x = x0; x <= x1; x++) {
              const v = data[x + nx * (y + ny * z)] * scale;
              if (v < mn) mn = v;
              if (v > mx) mx = v;
            }
        let m2 = 0, cnt = 0;
        for (let z = z0; z <= z1; z++)
          for (let y = y0; y <= y1; y++)
            for (let x = x0; x <= x1; x++) {
              m2 += (data[x + nx * (y + ny * z)] * scale - mn) ** 2;
              cnt++;
            }
        const o = (i + bx * (j + by * k)) * 4;
        out[o] = mn;
        out[o + 1] = Math.sqrt(m2 / cnt);
        out[o + 2] = mx;
      }
  return { data: out, dims: [bx, by, bz] };
}

function textureScale(data) {
  return data instanceof Uint8Array || data instanceof Uint8ClampedArray ? 1 / 255 : 1;
}

/**
 * CPU trilinear sample of a red-channel `Data3DTexture` at normalised coordinates (WebGL texel-centre
 * convention, clamp-to-edge) - the same value the shader reads (e.g. for gameplay "inside smoke" queries).
 * Allocation-free.
 */
export function sampleDensityTexture(tex, u, v, w) {
  const data = tex.image.data;
  const nx = tex.image.width, ny = tex.image.height, nz = tex.image.depth;
  const fx = Math.min(nx - 1, Math.max(0, u * nx - 0.5)), fy = Math.min(ny - 1, Math.max(0, v * ny - 0.5)), fz = Math.min(nz - 1, Math.max(0, w * nz - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
  const x1 = Math.min(nx - 1, x0 + 1), y1 = Math.min(ny - 1, y0 + 1), z1 = Math.min(nz - 1, z0 + 1);
  const ax = fx - x0, ay = fy - y0, az = fz - z0;
  const r0 = nx * (y0 + ny * z0), r1 = nx * (y1 + ny * z0), r2 = nx * (y0 + ny * z1), r3 = nx * (y1 + ny * z1);
  const c00 = data[r0 + x0] * (1 - ax) + data[r0 + x1] * ax;
  const c10 = data[r1 + x0] * (1 - ax) + data[r1 + x1] * ax;
  const c01 = data[r2 + x0] * (1 - ax) + data[r2 + x1] * ax;
  const c11 = data[r3 + x0] * (1 - ax) + data[r3 + x1] * ax;
  return ((c00 * (1 - ay) + c10 * ay) * (1 - az) + (c01 * (1 - ay) + c11 * ay) * az) * textureScale(data);
}

function makeValueNoise(rng) {
  const perm = new Uint8Array(512);
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    perm[i] = i;
    vals[i] = rng();
  }
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = perm[i];
    perm[i] = perm[j];
    perm[j] = t;
  }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const h = (x, y, z) => vals[perm[perm[perm[x & 255] + (y & 255)] + (z & 255)]];
  const s = (t) => t * t * (3 - 2 * t);
  return (x, y, z) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const fx = s(x - xi), fy = s(y - yi), fz = s(z - zi);
    const l = (a, b, t) => a + (b - a) * t;
    return l(
      l(l(h(xi, yi, zi), h(xi + 1, yi, zi), fx), l(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), fx), fy),
      l(l(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), fx), l(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), fx), fy),
      fz,
    );
  };
}

/**
 * Bakes `frames` red-float `Data3DTexture`s (`size^3`) of a rising, swirling smoke plume - a stand-in for an
 * offline simulation cache to drive `setDensitySequence`. Deterministic for a seeded `rng`.
 */
export function bakeSmokeSequence({ frames = 8, size = 32, rng = Math.random, rise = 0.35, octaves = 4, frequency = 3 } = {}) {
  const noise = makeValueNoise(rng);
  const out = [];
  for (let f = 0; f < frames; f++) {
    const time = f / Math.max(1, frames);
    const data = new Float32Array(size * size * size);
    for (let z = 0; z < size; z++)
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const px = (x + 0.5) / size * 2 - 1, py = (y + 0.5) / size * 2 - 1, pz = (z + 0.5) / size * 2 - 1;
          const h = (py + 1) * 0.5;
          const rad = 0.22 + 0.5 * h;
          const sw = 0.25 * Math.sin(py * 3 + time * 6.283);
          const r = Math.hypot(px - sw * h, pz) / rad;
          const env = Math.max(0, 1 - r) * Math.min(1, h * 6) * Math.min(1, (1 - h) * 3);
          let n = 0, amp = 0.5, fr = frequency;
          for (let o = 0; o < octaves; o++) {
            n += amp * noise(px * fr + 17.3 * o, (py - time * rise * 4) * fr, pz * fr - 5.1 * o);
            amp *= 0.5;
            fr *= 2.03;
          }
          data[x + size * (y + size * z)] = Math.max(0, env * 1.6 - (1 - n) * 0.9) * 2;
        }
    const tex = new THREE.Data3DTexture(data, size, size, size);
    tex.format = THREE.RedFormat;
    tex.type = THREE.FloatType;
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;
    out.push(tex);
  }
  return out;
}

/** GLSL: naive / jackknife transmittance and MIS-weight estimators (mirror the exported JS functions). */
export const VOLUME_ESTIMATOR_GLSL = /* glsl */ `
float naiveTransmittance(float tau) { return exp(-tau); }
float jackknifeTransmittance(float tau0, float tau1) { return cos(0.5 * abs(tau0 - tau1)) * exp(-0.5 * (tau0 + tau1)); }
float naiveMisWeight(float tau, vec2 num, vec2 den) { float t = exp(-tau); return (num.x * t + num.y) / (den.x * t + den.y); }
float jackknifeMisWeight(float tau0, float tau1, vec2 num, vec2 den) {
  float t = exp(-0.5 * (tau0 + tau1)); float s = 0.5 * abs(tau0 - tau1);
  float ct = cos(s) * t; float st = sin(s) * t;
  vec2 n = vec2(num.x * ct + num.y, num.x * st); vec2 d = vec2(den.x * ct + den.y, den.x * st);
  return dot(n, d) / dot(d, d);
}
`;

/** GLSL: `volumeDensity(p)` (object space) for the procedural / texture / sequence sources. */
export const VOLUME_DENSITY_GLSL = /* glsl */ `
uniform int uDensityMode; uniform sampler3D uDensityA; uniform sampler3D uDensityB; uniform float uBlend; uniform float uDensityScale;
uniform vec3 uBoxMin; uniform vec3 uBoxMax;
uniform float uTime; uniform float uNoiseScale; uniform vec3 uWind; uniform float uCoverage; uniform int uShape; uniform int uOctaves;
float vrHash(vec3 p) { p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vrNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(vrHash(i), vrHash(i + vec3(1, 0, 0)), f.x), mix(vrHash(i + vec3(0, 1, 0)), vrHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(vrHash(i + vec3(0, 0, 1)), vrHash(i + vec3(1, 0, 1)), f.x), mix(vrHash(i + vec3(0, 1, 1)), vrHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float volumeDensity(vec3 p) {
  vec3 q = (p - uBoxMin) / (uBoxMax - uBoxMin);
  if (uDensityMode != 0) return mix(texture(uDensityA, q).r, texture(uDensityB, q).r, uBlend) * uDensityScale;
  vec3 c = q * 2.0 - 1.0;
  float env;
  if (uShape == 0) env = 1.0 - smoothstep(0.3, 1.0, length(c));
  else if (uShape == 1) { vec3 a = abs(c); env = (1.0 - smoothstep(0.6, 1.0, max(a.x, a.z))) * (1.0 - smoothstep(-0.6, 0.9, c.y)); }
  else { float h = c.y * 0.5 + 0.5; float r = length(c.xz) / (0.2 + 0.6 * h); env = (1.0 - smoothstep(0.4, 1.0, r)) * smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.75, 1.0, h)); }
  if (env <= 0.0) return 0.0;
  vec3 x = p * uNoiseScale - uWind * uTime;
  float n = 0.0; float a = 0.5;
  for (int o = 0; o < 8; o++) { if (o >= uOctaves) break; n += a * vrNoise(x); x = x * 2.03 + vec3(17.1, 3.7, 9.2); a *= 0.5; }
  return max(0.0, env * 1.4 - (1.0 - n) * uCoverage) * uDensityScale;
}
`;

const FRAGMENT = /* glsl */ `
precision highp float; precision highp int; precision highp sampler3D; precision highp sampler2D;
#define VR_PI 3.14159265358979
${VOLUME_ESTIMATOR_GLSL}
${VOLUME_DENSITY_GLSL}
uniform int uUseBricks; uniform sampler3D uBricksA; uniform sampler3D uBricksB; uniform ivec3 uBrickRes; uniform vec3 uBrickCell;
uniform vec3 uLightDir; uniform vec3 uLightColor; uniform vec3 uAmbient; uniform vec3 uAlbedo; uniform float uG;
uniform int uPointCount; uniform vec3 uPointPos[${MAX_POINT_LIGHTS}]; uniform vec3 uPointColor[${MAX_POINT_LIGHTS}];
uniform int uSteps; uniform int uLightSteps; uniform int uMisSteps; uniform int uEstimator; uniform int uLightEstimator; uniform float uSeed;
uniform int uUseDepth; uniform sampler2D uDepthTex; uniform vec2 uResolution; uniform float uNear; uniform float uFar;
uniform vec3 uCamForward; uniform mat4 uObjToWorld;
varying vec3 vOrigin; varying vec3 vPos;

uint vrHashU(uint x) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
float vrRand(inout uint s) { s = vrHashU(s + 0x9e3779b9u); return float(s >> 8) * (1.0 / 16777216.0); }
float vrPhase(float c, float g) { float d = 1.0 + g * g - 2.0 * g * c; return (1.0 - g * g) / (4.0 * VR_PI * d * sqrt(d)); }
// Sign-safe direction: zero components become +-1e-7 with the sign kept, so 1/d, the DDA step sign and the first
// cell boundary all agree (an exact 0 must not be treated as negative by one and positive by the other).
vec3 vrSafeDir(vec3 d) {
  return vec3(abs(d.x) < 1e-7 ? (d.x < 0.0 ? -1e-7 : 1e-7) : d.x, abs(d.y) < 1e-7 ? (d.y < 0.0 ? -1e-7 : 1e-7) : d.y,
    abs(d.z) < 1e-7 ? (d.z < 0.0 ? -1e-7 : 1e-7) : d.z);
}
vec2 vrBox(vec3 ro, vec3 rd) {
  vec3 inv = 1.0 / vrSafeDir(rd);
  vec3 a = (uBoxMin - ro) * inv; vec3 b = (uBoxMax - ro) * inv;
  vec3 lo = min(a, b); vec3 hi = max(a, b);
  return vec2(max(max(lo.x, lo.y), lo.z), min(min(hi.x, hi.y), hi.z));
}
// Brick statistics (min, sqrt second moment about the min) of the blended density, scaled.
vec2 vrBrick(ivec3 b) {
  vec4 a = texelFetch(uBricksA, b, 0); vec4 c = texelFetch(uBricksB, b, 0);
  return vec2(mix(a.r, c.r, uBlend), mix(a.g, c.g, uBlend)) * uDensityScale;
}
// K (1 or 2) independent ray-marching optical-depth estimates along o + d t, t in [0, tMax], n samples each.
// Variance-aware (bricks): stratified in the importance CDF, control integrated exactly; else equidistant.
void estimateOpticalDepth(vec3 o, vec3 d, float tMax, int n, int K, inout uint seed, out float tau0, out float tau1) {
  tau0 = 0.0; tau1 = 0.0;
  if (tMax <= 0.0 || n <= 0) return;
  if (uUseBricks == 0) {
    float h = tMax / float(n);
    for (int i = 0; i < 256; i++) {
      if (i >= n) break;
      tau0 += volumeDensity(o + d * ((float(i) + vrRand(seed)) * h)) * h;
      if (K == 2) tau1 += volumeDensity(o + d * ((float(i) + vrRand(seed)) * h)) * h;
    }
    return;
  }
  // Brick cells are brickSize voxels wide (the last brick per axis may be clipped by the box).
  vec3 cellSize = uBrickCell;
  vec3 dS = vrSafeDir(d);
  vec3 inv = 1.0 / dS;
  ivec3 stp = ivec3(sign(dS));
  vec3 tDelta = abs(cellSize * inv);
  ivec3 c0 = clamp(ivec3(floor((o - uBoxMin) / cellSize)), ivec3(0), uBrickRes - 1);
  vec3 tNext0 = (uBoxMin + (vec3(c0) + vec3(greaterThan(dS, vec3(0.0)))) * cellSize - o) * inv;
  int maxIt = uBrickRes.x + uBrickRes.y + uBrickRes.z + 3;
  // Pass 1: total importance along the segment.
  float total = 0.0; float t = 0.0; ivec3 c = c0; vec3 tNext = tNext0;
  for (int it = 0; it < 512; it++) {
    if (it >= maxIt) break;
    float tEnd = min(min(tNext.x, tNext.y), min(tNext.z, tMax));
    total += max(tEnd - t, 0.0) * vrBrick(c).y;
    if (tEnd >= tMax) break;
    if (tNext.x <= tNext.y && tNext.x <= tNext.z) { c.x += stp.x; tNext.x += tDelta.x; } else if (tNext.y <= tNext.z) { c.y += stp.y; tNext.y += tDelta.y; } else { c.z += stp.z; tNext.z += tDelta.z; }
    if (any(lessThan(c, ivec3(0))) || any(greaterThanEqual(c, uBrickRes))) break;
    t = tEnd;
  }
  // Pass 2: walk the CDF, sampling where the stratified targets fall.
  float cdfStep = total / float(n);
  int i0 = 0; int i1 = 0;
  float next0 = total > 0.0 ? vrRand(seed) * cdfStep : 1e30;
  float next1 = (K == 2 && total > 0.0) ? vrRand(seed) * cdfStep : 1e30;
  float C = 0.0; float control = 0.0; t = 0.0; c = c0; tNext = tNext0;
  for (int it = 0; it < 512; it++) {
    if (it >= maxIt) break;
    float tEnd = min(min(tNext.x, tNext.y), min(tNext.z, tMax));
    vec2 st = vrBrick(c);
    float len = max(tEnd - t, 0.0);
    control += len * st.x;
    float Cend = C + len * st.y;
    for (int s = 0; s < 512; s++) {
      float nx = min(next0, next1);
      if (nx >= Cend || st.y <= 0.0) break;
      float ts = t + (nx - C) / st.y;
      float contrib = (volumeDensity(o + d * ts) - st.x) / st.y * cdfStep;
      if (next0 <= next1) { tau0 += contrib; i0++; next0 = i0 < n ? (float(i0) + vrRand(seed)) * cdfStep : 1e30; }
      else { tau1 += contrib; i1++; next1 = i1 < n ? (float(i1) + vrRand(seed)) * cdfStep : 1e30; }
    }
    C = Cend;
    if (tEnd >= tMax) break;
    if (tNext.x <= tNext.y && tNext.x <= tNext.z) { c.x += stp.x; tNext.x += tDelta.x; } else if (tNext.y <= tNext.z) { c.y += stp.y; tNext.y += tDelta.y; } else { c.z += stp.z; tNext.z += tDelta.z; }
    if (any(lessThan(c, ivec3(0))) || any(greaterThanEqual(c, uBrickRes))) break;
    t = tEnd;
  }
  tau0 += control; tau1 += control;
}
// Transmittance along a segment at a total budget of 'samples' density lookups (jackknife: two halves; setSteps()
// keeps budgets even so both estimators take exactly the same number of samples).
float estimateTransmittance(vec3 o, vec3 d, float tMax, int samples, inout uint seed) {
  float a, b;
  if (uLightEstimator == 1) { estimateOpticalDepth(o, d, tMax, samples / 2, 2, seed, a, b); return jackknifeTransmittance(a, b); }
  estimateOpticalDepth(o, d, tMax, samples, 1, seed, a, b); return naiveTransmittance(a);
}
float lightTransmittance(vec3 p, vec3 dir, float maxDist, inout uint seed) {
  vec2 tb = vrBox(p, dir);
  return estimateTransmittance(p, dir, min(tb.y, maxDist), uLightSteps, seed);
}
float misRatio(vec3 o, vec3 d, float t, float kappa, float pdfOther, inout uint seed) {
  float a, b;
  if (uLightEstimator == 1) { estimateOpticalDepth(o, d, t, uMisSteps / 2, 2, seed, a, b); return jackknifeMisWeight(a, b, vec2(kappa, 0.0), vec2(kappa, pdfOther)); }
  estimateOpticalDepth(o, d, t, uMisSteps, 1, seed, a, b); return naiveMisWeight(a, vec2(kappa, 0.0), vec2(kappa, pdfOther));
}

void main() {
  vec3 ro = vOrigin; vec3 rd = normalize(vPos - vOrigin);
  vec2 tb = vrBox(ro, rd);
  float tn = max(tb.x, 0.0); float tf = tb.y;
  if (uUseDepth == 1) {
    float z = texture(uDepthTex, gl_FragCoord.xy / uResolution).r * 2.0 - 1.0;
    float viewZ = 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear));
    vec3 rw = mat3(uObjToWorld) * rd;
    tf = min(tf, viewZ / max(dot(rw, uCamForward), 1e-6));
  }
  if (tf <= tn) discard;
  uint seed = vrHashU(uint(gl_FragCoord.x) * 1973u + uint(gl_FragCoord.y) * 9277u + uint(uSeed) * 26699u);
  int K = uEstimator == 1 ? 2 : 1;
  int strata = max(1, uSteps / K);
  float h = (tf - tn) / float(strata);
  float phase = vrPhase(dot(rd, uLightDir), uG);
  float tauA = 0.0; float tauB = 0.0; float Tpre = 1.0; vec3 L = vec3(0.0);
  // Distance sample for point-light MIS: invert the (mean) optical-depth estimate (ray-marching free flight).
  float tauTarget = -log(1.0 - vrRand(seed)); float tDist = -1.0;
  for (int s = 0; s < 512; s++) {
    if (s >= strata) break;
    float t0 = tn + float(s) * h;
    float ua = vrRand(seed) * h; vec3 pa = ro + rd * (t0 + ua); float ka = volumeDensity(pa);
    float kb = 0.0; float ub = 0.0; vec3 pb = pa;
    if (K == 2) { ub = vrRand(seed) * h; pb = ro + rd * (t0 + ub); kb = volumeDensity(pb); }
    // Extinction-weighted source, each sample additionally weighted by its attenuation from the stratum start
    // under the stratum's mean extinction (resolves front-to-back order when one stratum holds two samples).
    float kbar = K == 2 ? 0.5 * (ka + kb) : ka;
    float wa = ka * exp(-kbar * ua); float wb = kb * exp(-kbar * ub);
    vec3 kS = vec3(0.0);
    if (ka > 0.0) kS += wa * (uLightColor * (lightTransmittance(pa, uLightDir, 1e30, seed) * phase) + uAmbient);
    if (kb > 0.0) kS += wb * (uLightColor * (lightTransmittance(pb, uLightDir, 1e30, seed) * phase) + uAmbient);
    float mPrev = K == 2 ? 0.5 * (tauA + tauB) : tauA;
    tauA += ka * h; tauB += kb * h;
    float mNew = K == 2 ? 0.5 * (tauA + tauB) : tauA;
    if (tDist < 0.0 && mNew >= tauTarget && mNew > mPrev) tDist = t0 + (tauTarget - mPrev) / (mNew - mPrev) * h;
    // In-scattering of the stratum = T(stratum start) x (1 - T(stratum)) x source, where both transmittances use the
    // selected estimator (jackknife: the A / B samples are two independent estimates of the stratum's optical
    // depth), so the in-stratum attenuation is bias-corrected like the prefix.
    float Tstr = K == 2 ? jackknifeTransmittance(ka * h, kb * h) : naiveTransmittance(ka * h);
    if (wa + wb > 0.0) L += Tpre * (1.0 - Tstr) / (wa + wb) * kS;
    float Tnew = K == 2 ? jackknifeTransmittance(tauA, tauB) : naiveTransmittance(tauA);
    Tpre = Tnew;
    if (mNew > 12.0) break;
  }
  L *= uAlbedo;
  // Point lights: MIS of free-flight (distance) and equiangular sampling; the balance-heuristic weight
  // kappa T / (kappa T + p_equi) is estimated with the selected (naive / jackknife) MIS-weight estimator.
  for (int i = 0; i < ${MAX_POINT_LIGHTS}; i++) {
    if (i >= uPointCount) break;
    vec3 lp = uPointPos[i];
    float delta = dot(lp - ro, rd);
    float D = max(length(ro + rd * delta - lp), 1e-4);
    float thA = atan((tn - delta) / D); float thB = atan((tf - delta) / D);
    float te = delta + D * tan(mix(thA, thB, vrRand(seed)));
    for (int j = 0; j < 2; j++) {
      float t = j == 0 ? tDist : te;
      if (t < tn || t > tf) continue;
      vec3 p = ro + rd * t;
      float kappa = volumeDensity(p);
      if (kappa <= 0.0) continue;
      float pe = D / ((thB - thA) * (D * D + (t - delta) * (t - delta)));
      vec3 toL = lp - p; float r2 = dot(toL, toL); float r = sqrt(r2);
      vec3 Lo = uAlbedo * uPointColor[i] * (vrPhase(dot(rd, toL / r), uG) / r2 * lightTransmittance(p, toL / r, r, seed));
      L += Lo * misRatio(ro + rd * tn, rd, t - tn, kappa, pe, seed);
    }
  }
  // No clamping: the jackknife estimate may dip slightly below zero; clamping it away adds bias (paper sec. 3.3).
  gl_FragColor = vec4(L, 1.0 - Tpre);
}
`;

const VERTEX = /* glsl */ `
varying vec3 vOrigin; varying vec3 vPos;
void main() {
  vPos = position;
  vOrigin = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SHAPES = { sphere: 0, fogBank: 1, plume: 2 };
const ESTIMATORS = { naive: 0, jackknife: 1 };

function makeBrickTexture(stats) {
  const [bx, by, bz] = stats.dims;
  const tex = new THREE.Data3DTexture(stats.data, bx, by, bz);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.FloatType;
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function emptyTexture3D() {
  const tex = new THREE.Data3DTexture(new Float32Array(4), 1, 1, 1);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.FloatType;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Ray-marched participating medium in a box (object space = `bounds`). Add `mesh` after opaque geometry; pass a
 * scene depth texture (`setDepthTexture`) so the march stops at opaque surfaces. Call `update(dt)` every frame.
 */
export class VolumeRaymarcher {
  /**
   * Estimator choice (measured in `tests/papers/test-volumes.mjs`, 64 view + 4 light samples): "jackknife" cuts the
   * Jensen bias of exp(-tau) 7-9x but roughly doubles per-frame noise (single-frame MAE 1.7-1.9x naive), because
   * each of its two estimates gets half the samples and cos(S) adds variance. It wins once frames are
   * accumulated (TAA with long history, captures, offline bakes, low light-sample budgets on dense media);
   * per-frame it loses. The default is therefore "naive" (lowest error for a single real-time frame); select
   * "jackknife" when the output is temporally accumulated.
   * @param {object} [o]
   * @param {THREE.Box3} [o.bounds] object-space box (default unit cube centred at the origin).
   * @param {THREE.Data3DTexture|THREE.Data3DTexture[]|null} [o.density] texture / sequence, or null = procedural.
   * @param {"sphere"|"fogBank"|"plume"} [o.shape="sphere"] procedural envelope.
   * @param {"naive"|"jackknife"} [o.estimator="naive"]
   * @param {number} [o.steps=32] view-ray density samples. @param {number} [o.lightSteps=8] per light ray
   *   (all budgets are rounded down to even numbers so both estimators use identical sample counts).
   * @param {boolean} [o.importanceSampling=true] variance-aware sampling (paper sec. 4.2): brick statistics of
   *   textures (min control + sqrt second moment), or envelope upper bounds for the procedural source.
   */
  constructor({
    bounds = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5)),
    density = null,
    fps = 24,
    loop = true,
    shape = "sphere",
    densityScale = 4,
    noiseScale = 3,
    wind = new THREE.Vector3(0.1, 0.35, 0),
    coverage = 0.9,
    octaves = 4,
    estimator = "naive",
    steps = 32,
    lightSteps = 8,
    misSteps = 8,
    brickSize = 4,
    importanceSampling = true,
    lightDirection = new THREE.Vector3(0.5, 0.8, 0.3),
    lightColor = new THREE.Color(4, 3.8, 3.5),
    ambient = new THREE.Color(0.25, 0.3, 0.4),
    albedo = new THREE.Color(0.95, 0.95, 0.95),
    anisotropy = 0.3,
    pointLights = [],
    seed = 0,
  } = {}) {
    this.bounds = bounds.clone();
    this.brickSize = brickSize;
    this.importanceSampling = importanceSampling;
    this.time = 0;
    this.frame = seed;
    this.frames = null;
    this.fps = fps;
    this.loop = loop;
    this._brickCache = new Map();
    this._empty = emptyTexture3D();
    this.uniforms = {
      uDensityMode: { value: 0 }, uDensityA: { value: this._empty }, uDensityB: { value: this._empty }, uBlend: { value: 0 },
      uDensityScale: { value: densityScale },
      uBoxMin: { value: this.bounds.min.clone() }, uBoxMax: { value: this.bounds.max.clone() },
      uTime: { value: 0 }, uNoiseScale: { value: noiseScale }, uWind: { value: wind.clone() }, uCoverage: { value: coverage },
      uShape: { value: SHAPES[shape] ?? 0 }, uOctaves: { value: octaves },
      uUseBricks: { value: 0 }, uBricksA: { value: this._empty }, uBricksB: { value: this._empty }, uBrickRes: { value: new THREE.Vector3(1, 1, 1) },
      uBrickCell: { value: new THREE.Vector3(1, 1, 1) },
      uLightDir: { value: lightDirection.clone().normalize() }, uLightColor: { value: new THREE.Color().copy(lightColor) },
      uAmbient: { value: new THREE.Color().copy(ambient) }, uAlbedo: { value: new THREE.Color().copy(albedo) }, uG: { value: anisotropy },
      uPointCount: { value: 0 },
      uPointPos: { value: Array.from({ length: MAX_POINT_LIGHTS }, () => new THREE.Vector3()) },
      uPointColor: { value: Array.from({ length: MAX_POINT_LIGHTS }, () => new THREE.Color(0, 0, 0)) },
      uSteps: { value: 2 }, uLightSteps: { value: 2 }, uMisSteps: { value: 2 },
      uEstimator: { value: ESTIMATORS[estimator] ?? 1 }, uLightEstimator: { value: ESTIMATORS[estimator] ?? 1 }, uSeed: { value: seed },
      uUseDepth: { value: 0 }, uDepthTex: { value: null }, uResolution: { value: new THREE.Vector2(1, 1) },
      uNear: { value: 0.1 }, uFar: { value: 100 }, uCamForward: { value: new THREE.Vector3(0, 0, -1) }, uObjToWorld: { value: new THREE.Matrix4() },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const size = this.bounds.getSize(_v), center = this.bounds.getCenter(_w);
    this.geometry = new THREE.BoxGeometry(size.x, size.y, size.z).translate(center.x, center.y, center.z);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.onBeforeRender = (renderer, scene, camera) => this._beforeRender(renderer, camera);
    this.setPointLights(pointLights);
    this.setSteps(steps, lightSteps, misSteps);
    if (Array.isArray(density)) this.setDensitySequence(density, { fps, loop });
    else if (density) this.setDensityTexture(density);
    else this.setProcedural();
  }

  _beforeRender(renderer, camera) {
    const u = this.uniforms;
    u.uObjToWorld.value.copy(this.mesh.matrixWorld);
    camera.getWorldDirection(u.uCamForward.value);
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
    const rt = renderer.getRenderTarget();
    if (rt) u.uResolution.value.set(rt.width, rt.height);
    else u.uResolution.value.copy(renderer.getDrawingBufferSize(_size));
  }

  /** "naive" (exp of one estimate) or "jackknife" (two half-budget estimates, Peters 2025). */
  setEstimator(mode) {
    this.uniforms.uEstimator.value = this.uniforms.uLightEstimator.value = ESTIMATORS[mode] ?? 1;
  }

  /**
   * Density-sample budgets: view ray, each light ray, each MIS-weight optical-depth estimate. Rounded down to even
   * (minimum 2) so "naive" (one estimate of N) and "jackknife" (two of N/2) take identical sample counts.
   */
  setSteps(view, light = this.uniforms.uLightSteps.value, mis = this.uniforms.uMisSteps.value) {
    const even = (n) => Math.max(2, (n | 0) & ~1);
    this.uniforms.uSteps.value = even(view);
    this.uniforms.uLightSteps.value = even(light);
    this.uniforms.uMisSteps.value = even(mis);
  }

  /** Up to 4 point lights `{ position: Vector3 (object space), color: Color (intensity, W/sr-like) }`. */
  setPointLights(list) {
    const n = Math.min(MAX_POINT_LIGHTS, list.length);
    for (let i = 0; i < n; i++) {
      this.uniforms.uPointPos.value[i].copy(list[i].position);
      this.uniforms.uPointColor.value[i].copy(list[i].color);
    }
    this.uniforms.uPointCount.value = n;
  }

  /** Scene depth texture (perspective camera) so the march stops at opaque geometry; `null` disables. */
  setDepthTexture(depthTexture) {
    this.uniforms.uDepthTex.value = depthTexture;
    this.uniforms.uUseDepth.value = depthTexture ? 1 : 0;
  }

  /** Toggles the paper's variance-aware importance sampling (per-brick control + sqrt-second-moment importance). */
  setImportanceSampling(on) {
    this.importanceSampling = !!on;
    if (this.frames) this._applySequence();
    else this.setProcedural();
  }

  /**
   * Switches back to the animated procedural fbm density. Variance-aware sampling then uses per-brick upper bounds
   * of the (static) shape envelope as importance with a zero control (the fbm itself is unbounded in time).
   */
  setProcedural({ shape, noiseScale, coverage, octaves, wind } = {}) {
    this.frames = null;
    this._evictBricks();
    const u = this.uniforms;
    u.uDensityMode.value = 0;
    u.uBlend.value = 0;
    if (shape !== undefined) u.uShape.value = SHAPES[shape] ?? 0;
    if (noiseScale !== undefined) u.uNoiseScale.value = noiseScale;
    if (coverage !== undefined) u.uCoverage.value = coverage;
    if (octaves !== undefined) u.uOctaves.value = octaves;
    if (wind) u.uWind.value.copy(wind);
    if (this.importanceSampling) {
      const b = this._envelopeBricks(u.uShape.value);
      u.uBricksA.value = u.uBricksB.value = b;
      u.uBrickRes.value.set(b.image.width, b.image.height, b.image.depth);
      u.uBrickCell.value.copy(this.bounds.max).sub(this.bounds.min).divide(u.uBrickRes.value);
      u.uUseBricks.value = 1;
    } else {
      u.uUseBricks.value = 0;
      u.uBricksA.value = u.uBricksB.value = this._empty;
    }
  }

  _envelopeBricks(shape, res = 8, probes = 6) {
    const key = `envelope:${shape}`;
    let tex = this._brickCache.get(key);
    if (tex) return tex;
    const ss = (a, b, x) => {
      const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const env = (x, y, z) => {
      if (shape === 0) return 1 - ss(0.3, 1, Math.hypot(x, y, z));
      if (shape === 1) return (1 - ss(0.6, 1, Math.max(Math.abs(x), Math.abs(z)))) * (1 - ss(-0.6, 0.9, y));
      const h = y * 0.5 + 0.5;
      const r = Math.hypot(x, z) / (0.2 + 0.6 * h);
      return (1 - ss(0.4, 1, r)) * ss(0, 0.12, h) * (1 - ss(0.75, 1, h));
    };
    const data = new Float32Array(res * res * res * 4);
    for (let k = 0; k < res; k++)
      for (let j = 0; j < res; j++)
        for (let i = 0; i < res; i++) {
          let mx = 0;
          for (let c = 0; c <= probes; c++)
            for (let b = 0; b <= probes; b++)
              for (let a = 0; a <= probes; a++) {
                // Probe the brick plus a 10% apron in [-1, 1]^3 coordinates.
                const px = ((i - 0.1 + (1.2 * a) / probes) / res) * 2 - 1;
                const py = ((j - 0.1 + (1.2 * b) / probes) / res) * 2 - 1;
                const pz = ((k - 0.1 + (1.2 * c) / probes) / res) * 2 - 1;
                mx = Math.max(mx, 1.4 * env(px, py, pz));
              }
          const o = (i + res * (j + res * k)) * 4;
          data[o + 1] = mx; // importance: upper bound of the density deviation from the zero control
          data[o + 2] = mx;
        }
    tex = makeBrickTexture({ data, dims: [res, res, res] });
    this._brickCache.set(key, tex);
    return tex;
  }

  /** Static red-channel density texture (values scaled by `densityScale`). */
  setDensityTexture(texture) {
    this.setDensitySequence([texture], { fps: 1, loop: false });
  }

  /**
   * Plays back baked density frames (e.g. an offline smoke / fire sim cache). `update(dt)` advances the clock;
   * the shader linearly blends frame `k` and `k + 1` (`loop` wraps the last frame back to the first).
   */
  setDensitySequence(frames, { fps = 24, loop = true } = {}) {
    if (!frames.length) throw new Error("VolumeRaymarcher.setDensitySequence: empty frame list");
    this.frames = frames;
    this._evictBricks();
    this.fps = fps;
    this.loop = loop;
    this.sequenceTime = 0;
    this.uniforms.uDensityMode.value = 1;
    this._applySequence();
  }

  _bricksFor(tex) {
    let b = this._brickCache.get(tex);
    if (!b) {
      const data = tex.image.data;
      const stats = computeBrickStatistics(data, [tex.image.width, tex.image.height, tex.image.depth], this.brickSize, textureScale(data));
      b = makeBrickTexture(stats);
      this._brickCache.set(tex, b);
    }
    return b;
  }

  /** Drops cached brick textures of density frames that are no longer part of the active sequence. */
  _evictBricks() {
    for (const [key, tex] of this._brickCache) {
      if (typeof key === "string" || (this.frames && this.frames.includes(key))) continue;
      tex.dispose();
      this._brickCache.delete(key);
    }
  }

  _applySequence() {
    const n = this.frames.length;
    let f = this.sequenceTime * this.fps;
    f = this.loop ? ((f % n) + n) % n : Math.min(Math.max(f, 0), n - 1);
    const k = Math.min(n - 1, Math.floor(f));
    const k1 = this.loop ? (k + 1) % n : Math.min(k + 1, n - 1);
    const u = this.uniforms;
    u.uDensityA.value = this.frames[k];
    u.uDensityB.value = this.frames[k1];
    u.uBlend.value = k1 === k ? 0 : f - k;
    this.frameIndex = k;
    if (this.importanceSampling && this.frames[k].image?.data) {
      const ba = this._bricksFor(this.frames[k]);
      u.uBricksA.value = ba;
      u.uBricksB.value = this._bricksFor(this.frames[k1]);
      u.uBrickRes.value.set(ba.image.width, ba.image.height, ba.image.depth);
      // Brick = brickSize voxels; the last brick per axis is clipped when dims are not multiples of brickSize.
      const img = this.frames[k].image;
      u.uBrickCell.value.copy(this.bounds.max).sub(this.bounds.min).divide(_v.set(img.width, img.height, img.depth)).multiplyScalar(this.brickSize);
      u.uUseBricks.value = 1;
    } else {
      u.uUseBricks.value = 0;
      u.uBricksA.value = u.uBricksB.value = this._empty;
    }
  }

  /** Advances procedural animation and sequence playback by `dt` seconds and re-seeds per-pixel jitter. */
  update(dt = 0) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this.uniforms.uSeed.value = this.frame++ & 0xffff;
    if (this.frames) {
      this.sequenceTime += dt;
      this._applySequence();
    }
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    this._empty.dispose();
    for (const t of this._brickCache.values()) t.dispose();
    this._brickCache.clear();
  }
}
