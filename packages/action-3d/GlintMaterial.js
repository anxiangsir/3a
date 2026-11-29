// Constant-time glinty NDF for MeshStandardMaterial / MeshPhysicalMaterial (onBeforeCompile patch).
// Implements: Kemppinen, Paulin, Thonat, Thiery, Lehtinen, Boubekeur, "Evaluating and Sampling Glinty NDFs
// in Constant Time", ACM Transactions on Graphics 44(6), SIGGRAPH Asia 2025, doi:10.1145/3763282.
//
// The micro-facet NDF D(ω) is replaced by a 4D point process: facets live on an implicit multiscale grid over
// [0,1]² (position) × U (NDF prior space, a disk), one jittered point per 4D cell, generated on the fly from a
// hash of the cell index. The NDF-specific map T: Ω → U (GGX: Atanasov-style ellipsoid transform + Lambert
// azimuthal equal-area projection; Beckmann: Marsaglia polar map onto the slope Gaussian) sends the smooth NDF to
// the uniform distribution on U, so each facet is a Gaussian lobe of width σ_μ·√|J_T| in U space. Per pixel we
// pick the grid level whose spatial cell matches the (Gaussian) pixel footprint, enumerate the 3×3 spatial × 2×2
// angular neighbouring cells of (x, T(h)) on two MIP levels blended with a mollified Russian roulette, and add the
// analytic erf-based compensation term for all facets outside the angular neighbourhood (paper Sec. 3.3.4), so the
// model converges to the smooth NDF under growing footprints. Anisotropy, per-facet colour and a one-sample
// importance-sampled environment term (facet normal proposal drawn uniformly in U, paper Sec. 3.3.5) are supported.
// The official Shadertoy (tcdGDl) could not be fetched (Cloudflare); this is implemented from the paper.
import * as THREE from "three";

const GLINT_MAX_LEVEL = 20;
const GLINT_KAPPA = 5; // spatial cell size / pixel-filter σ_major at the fine blend level (3×3 cells ⇒ ≥ ±2.5σ coverage)
const GLINT_ROULETTE_EPS = 0.1;

/**
 * GLSL for the glint NDF. Requires `uGlint*` uniforms (see `makeGlintUniforms`) and `#define GLINT_BECKMANN 0|1`.
 * `glintEvalNdf(uv, hLocal, st0, st1)` returns the (per-colour) filtered NDF D̃(x, h) for a half vector in the local
 * tangent frame and a pixel footprint given by the uv screen derivatives.
 */
export const GLINT_GLSL = /* glsl */ `
uniform float uGlintN0;        // sqrt(points per unit uv area)
uniform float uGlintMicro;     // σ_μ: roughness of a single facet
uniform float uGlintFilter;    // pixel filter σ in pixels
uniform float uGlintAniso;     // 0 = isotropic
uniform float uGlintAnisoRot;  // tangent-plane rotation of the anisotropy axis (radians)
uniform float uGlintUvScale;
uniform float uGlintSeed;
uniform float uGlintColorMix;  // 0 = white facets, 1 = mix(colorA, colorB, r)
uniform vec3 uGlintColorA, uGlintColorB;
uniform float uGlintMaxNdf;

const float GLINT_PI = 3.14159265358979;

uvec4 glintPcg4d(uvec4 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
  v ^= v >> 16u;
  v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
  return v;
}

float glintErf(float x) {
  float s = sign(x); x = abs(x);
  float t = 1.0 / (1.0 + 0.3275911 * x);
  float y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-x * x);
  return s * y;
}

// Gaussian mass of N(h, s) on [lo, hi].
float glintGauss1d(float lo, float hi, float h, float s) {
  float k = 0.70710678118 / s;
  return 0.5 * (glintErf((hi - h) * k) - glintErf((lo - h) * k));
}

// Smooth NDF (local frame), T and T^-1 for the configured prior.
float glintSmoothD(vec3 h, vec2 alpha) {
  if (h.z <= 0.0) return 0.0;
#if GLINT_BECKMANN
  float sx = h.x / (h.z * alpha.x), sy = h.y / (h.z * alpha.y);
  float z2 = h.z * h.z;
  return exp(-(sx * sx + sy * sy)) / (GLINT_PI * alpha.x * alpha.y * z2 * z2);
#else
  float q = h.x * h.x / (alpha.x * alpha.x) + h.y * h.y / (alpha.y * alpha.y) + h.z * h.z;
  return 1.0 / (GLINT_PI * alpha.x * alpha.y * q * q);
#endif
}

vec2 glintT(vec3 h, vec2 alpha) {
#if GLINT_BECKMANN
  vec2 z = vec2(-h.x / (alpha.x * h.z), -h.y / (alpha.y * h.z));
  float q = dot(z, z);
  if (q < 1e-12) return vec2(0.0);
  return z * (sqrt(1.0 - exp(-q)) / sqrt(q));
#else
  vec3 t = normalize(vec3(h.x / alpha.x, h.y / alpha.y, h.z));
  return t.xy / sqrt(1.0 + t.z);
#endif
}

vec3 glintTinv(vec2 u, vec2 alpha) {
  float r2 = min(dot(u, u), 0.999999);
#if GLINT_BECKMANN
  float q = -log(1.0 - r2);
  vec2 z = r2 > 1e-12 ? u * sqrt(q / r2) : vec2(0.0);
  return normalize(vec3(-alpha.x * z.x, -alpha.y * z.y, 1.0));
#else
  float z = 1.0 - r2;
  vec2 xy = u * sqrt(1.0 + z);
  return normalize(vec3(alpha.x * xy.x, alpha.y * xy.y, z));
#endif
}

vec2 glintAlpha(float alpha) {
  return max(vec2(alpha * (1.0 + uGlintAniso), alpha * (1.0 - uGlintAniso)), vec2(1e-3));
}

struct GlintFootprint { float a, b, c, invDet, norm, level; };

// Σ_s = σ_p² (st0 st0ᵀ + st1 st1ᵀ); level λ = log2(κ σ_major N0).
GlintFootprint glintFootprint(vec2 st0, vec2 st1) {
  float sp = uGlintFilter * uGlintFilter;
  GlintFootprint fp;
  fp.a = sp * (st0.x * st0.x + st1.x * st1.x) + 1e-14;
  fp.b = sp * (st0.x * st0.y + st1.x * st1.y);
  fp.c = sp * (st0.y * st0.y + st1.y * st1.y) + 1e-14;
  float det = max(fp.a * fp.c - fp.b * fp.b, 1e-28);
  fp.invDet = 1.0 / det;
  fp.norm = 1.0 / (2.0 * GLINT_PI * sqrt(det));
  float mid = 0.5 * (fp.a + fp.c);
  float major2 = mid + sqrt(max(0.25 * (fp.a - fp.c) * (fp.a - fp.c) + fp.b * fp.b, 0.0));
  fp.level = clamp(log2(${GLINT_KAPPA.toFixed(1)} * sqrt(major2) * uGlintN0), 0.0, ${GLINT_MAX_LEVEL.toFixed(1)});
  return fp;
}

float glintSpatialFilter(GlintFootprint fp, vec2 d) {
  float q = (fp.c * d.x * d.x - 2.0 * fp.b * d.x * d.y + fp.a * d.y * d.y) * fp.invDet;
  return exp(-0.5 * q) * fp.norm;
}

// Explicit sum over the 3×3 spatial × 2×2 angular neighbourhood at one level plus the compensation integral.
void glintGatherLevel(float level, float roulette, vec2 uv, vec2 h, float s, GlintFootprint fp, inout vec3 sumW, inout float comp) {
  float na = exp2(level);
  float cs = na / uGlintN0;
  float ca = 2.0 / na;
  vec2 ij0 = floor(uv / cs);
  vec2 ab0 = floor((h + 1.0) / ca - 0.5);
  vec2 lo = max(vec2(-1.0), ab0 * ca - 1.0);
  vec2 hi = min(vec2(1.0), (ab0 + 2.0) * ca - 1.0);
  float inside = (lo.x < hi.x && lo.y < hi.y) ? glintGauss1d(lo.x, hi.x, h.x, s) * glintGauss1d(lo.y, hi.y, h.y, s) : 0.0;
  comp += roulette * max(glintGauss1d(-1.0, 1.0, h.x, s) * glintGauss1d(-1.0, 1.0, h.y, s) - inside, 0.0);
  float invS2 = 1.0 / (s * s);
  float gaussNorm = invS2 / (2.0 * GLINT_PI);
  uint lvl = uint(level + 0.5) * 1048576u;
  uint seed = uint(uGlintSeed);
  for (int dj = -1; dj <= 1; dj++) {
    for (int di = -1; di <= 1; di++) {
      vec2 ij = ij0 + vec2(float(di), float(dj));
      for (int db = 0; db <= 1; db++) {
        for (int da = 0; da <= 1; da++) {
          vec2 ab = ab0 + vec2(float(da), float(db));
          if (ab.x < 0.0 || ab.y < 0.0 || ab.x >= na || ab.y >= na) continue;
          uvec4 r = glintPcg4d(uvec4(uint(int(ij.x) + 65536), uint(int(ij.y) + 65536), uint(ab.x) + 65536u + lvl, uint(ab.y) + 65536u + seed));
          vec4 rf = vec4(r) * (1.0 / 4294967296.0);
          vec2 ui = (ab + rf.zw) * ca - 1.0;
          if (dot(ui, ui) > 1.0) continue;
          uvec4 r2 = glintPcg4d(r);
          vec2 rf2 = vec2(r2.xy) * (1.0 / 4294967296.0);
          float w = smoothstep(max(0.0, rf2.x - ${GLINT_ROULETTE_EPS}), min(1.0, rf2.x + ${GLINT_ROULETTE_EPS}), roulette);
          if (w <= 0.0) continue;
          vec2 xi = (ij + rf.xy) * cs;
          vec2 du = h - ui;
          w *= exp(-0.5 * dot(du, du) * invS2) * gaussNorm * glintSpatialFilter(fp, xi - uv);
          sumW += w * mix(vec3(1.0), mix(uGlintColorA, uGlintColorB, rf2.y), uGlintColorMix);
        }
      }
    }
  }
}

// Lobe mass inside the enclosing unit square (lobes are renormalised to it so the model stays energy-preserving when
// σ_μ√|J_T| approaches the size of U).
float glintSquareMass(vec2 h, float s) {
  return max(glintGauss1d(-1.0, 1.0, h.x, s) * glintGauss1d(-1.0, 1.0, h.y, s), 1e-6);
}

// Returns D̃ = D(h) · [ (Σ w_i c_i)/ρ + C · c̄ ] / m□ with ρ = P/|□| = N0²/4 (points per unit uv area per unit U-square area).
vec3 glintEvalNdfU(vec2 uv, vec2 hU, float dSmooth, GlintFootprint fp) {
  if (dSmooth <= 0.0) return vec3(0.0);
  float s = clamp(uGlintMicro * sqrt(GLINT_PI * dSmooth), 1e-4, 4.0);
  float la = floor(fp.level);
  float wb = fp.level - la;
  vec3 sumW = vec3(0.0);
  float comp = 0.0;
  glintGatherLevel(la, 1.0 - wb, uv, hU, s, fp, sumW, comp);
  if (wb > 0.0) glintGatherLevel(la + 1.0, wb, uv, hU, s, fp, sumW, comp);
  float rho = 0.25 * uGlintN0 * uGlintN0;
  vec3 meanColor = mix(vec3(1.0), mix(uGlintColorA, uGlintColorB, 0.5), uGlintColorMix);
  return min(dSmooth * (sumW / rho + comp * meanColor) / glintSquareMass(hU, s), vec3(uGlintMaxNdf));
}

vec3 glintEvalNdf(vec2 uv, vec3 hLocal, float alpha, vec2 st0, vec2 st1) {
  vec2 al = glintAlpha(alpha);
  float d = glintSmoothD(hLocal, al);
  return glintEvalNdfU(uv, glintT(hLocal, al), d, glintFootprint(st0, st1));
}
`;

const GLINT_PARS_FRAGMENT = /* glsl */ `
varying vec2 vGlintUv;
varying vec3 vGlintWorldPos;
${GLINT_GLSL}
vec2 gGlintUv; vec2 gGlintSt0; vec2 gGlintSt1; mat3 gGlintTBN;
void glintSetup(vec3 surfNormal) {
#if GLINT_WORLD_UV
  vec3 wn = abs(normalize(cross(dFdx(vGlintWorldPos), dFdy(vGlintWorldPos))));
  vec2 uv = (wn.x > wn.y && wn.x > wn.z) ? vGlintWorldPos.zy : (wn.y > wn.z ? vGlintWorldPos.xz : vGlintWorldPos.xy);
#else
  vec2 uv = vGlintUv;
#endif
  uv *= uGlintUvScale;
  gGlintUv = uv;
  gGlintSt0 = dFdx(uv);
  gGlintSt1 = dFdy(uv);
  vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition);
  vec3 N = normalize(surfNormal);
  vec3 q1perp = cross(q1, N), q0perp = cross(N, q0);
  vec3 T = q1perp * gGlintSt0.x + q0perp * gGlintSt1.x;
  vec3 B = q1perp * gGlintSt0.y + q0perp * gGlintSt1.y;
  float det = max(dot(T, T), dot(B, B));
  float scale = det == 0.0 ? 0.0 : inversesqrt(det);
  T *= scale; B *= scale;
  float cr = cos(uGlintAnisoRot), sr = sin(uGlintAnisoRot);
  vec3 Tr = T * cr + B * sr, Br = B * cr - T * sr;
  gGlintTBN = mat3(Tr, Br, N);
}
vec3 glintD(vec3 halfDir, vec3 normal, float alpha) {
  vec3 hl = vec3(dot(halfDir, gGlintTBN[0]), dot(halfDir, gGlintTBN[1]), dot(halfDir, gGlintTBN[2]));
  return glintEvalNdf(gGlintUv, hl, alpha, gGlintSt0, gGlintSt1);
}
`;

const GLINT_ENV_FRAGMENT = /* glsl */ `
#if defined( USE_ENVMAP ) && defined( GLINT_ENV )
{
  vec2 gal = glintAlpha(pow2(material.roughness));
  uvec4 pr = glintPcg4d(uvec4(uint(gl_FragCoord.x), uint(gl_FragCoord.y), 7919u, uint(uGlintSeed) + 1u));
  vec2 pu = vec2(pr.xy) * (1.0 / 4294967296.0);
  float pr0 = sqrt(pu.x), pt = 2.0 * GLINT_PI * pu.y;
  vec2 u0 = vec2(pr0 * cos(pt), pr0 * sin(pt));
  vec3 h0 = glintTinv(u0, gal);
  float d0 = glintSmoothD(h0, gal);
  GlintFootprint gfp = glintFootprint(gGlintSt0, gGlintSt1);
  float gs = clamp(uGlintMicro * sqrt(GLINT_PI * d0), 1e-4, 4.0);
  float gla = floor(gfp.level), gwb = gfp.level - gla;
  vec3 gsum = vec3(0.0); float gcomp = 0.0;
  glintGatherLevel(gla, 1.0 - gwb, gGlintUv, u0, gs, gfp, gsum, gcomp);
  if (gwb > 0.0) glintGatherLevel(gla + 1.0, gwb, gGlintUv, u0, gs, gfp, gsum, gcomp);
  float gm = glintSquareMass(u0, gs);
  vec3 ratio = gsum / (0.25 * uGlintN0 * uGlintN0 * gm);
  vec3 hv = gGlintTBN * h0;
  vec3 facetRefl = reflect(-geometryViewDir, hv);
  facetRefl = inverseTransformDirection(facetRefl, viewMatrix);
  float envRough = clamp(sqrt(1.41421356 * uGlintMicro), 0.04, 1.0);
  vec3 facetRadiance = textureCubeUV(envMap, envMapRotation * facetRefl, envRough).rgb;
  radiance = radiance * (gcomp / gm) + facetRadiance * min(ratio, vec3(uGlintMaxNdf));
}
#endif
`;

/**
 * Uniforms for `patchGlintMaterial`. Mutate `.value`s at runtime (density change ⇒ `uGlintN0 = sqrt(density)`).
 */
export function makeGlintUniforms({
  density = 4e5,
  microRoughness = 0.05,
  filterSigma = 0.5,
  anisotropy = 0,
  anisotropyRotation = 0,
  uvScale = 1,
  seed = 1,
  colorMix = 0,
  colorA = 0xff4040,
  colorB = 0xffe040,
  maxNdf = 1e4,
} = {}) {
  return {
    uGlintN0: { value: Math.sqrt(density) },
    uGlintMicro: { value: microRoughness },
    uGlintFilter: { value: filterSigma },
    uGlintAniso: { value: anisotropy },
    uGlintAnisoRot: { value: anisotropyRotation },
    uGlintUvScale: { value: uvScale },
    uGlintSeed: { value: seed },
    uGlintColorMix: { value: colorMix },
    uGlintColorA: { value: new THREE.Color(colorA) },
    uGlintColorB: { value: new THREE.Color(colorB) },
    uGlintMaxNdf: { value: maxNdf },
  };
}

/**
 * Patches a MeshStandardMaterial / MeshPhysicalMaterial so its specular NDF (punctual lights, and the prefiltered
 * environment term when `env: true`) becomes the constant-time glinty NDF. Options: `ndf` ("ggx" | "beckmann"),
 * `worldUv` (planar world-space projection instead of the uv attribute), `env`, plus every `makeGlintUniforms`
 * option. Returns the uniform set (also stored on `material.userData.glintUniforms`).
 */
export function patchGlintMaterial(material, opts = {}) {
  if (material.userData.threeAGlint) return material.userData.glintUniforms;
  const { ndf = "ggx", worldUv = false, env = false, ...uniformOpts } = opts;
  const uniforms = makeGlintUniforms(uniformOpts);
  material.userData.threeAGlint = true;
  material.userData.glintUniforms = uniforms;
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey?.bind(material);
  const defines = `#define GLINT_BECKMANN ${ndf === "beckmann" ? 1 : 0}\n#define GLINT_WORLD_UV ${worldUv ? 1 : 0}\n${env ? "#define GLINT_ENV 1\n" : ""}`;
  material.onBeforeCompile = (sh, r) => {
    prev?.call(material, sh, r);
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vGlintUv;\nvarying vec3 vGlintWorldPos;")
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
vGlintUv = uv;
{ vec4 gwp = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  gwp = instanceMatrix * gwp;
#endif
  vGlintWorldPos = ( modelMatrix * gwp ).xyz; }`,
      );
    let chunk = THREE.ShaderChunk.lights_physical_pars_fragment;
    const at = chunk.indexOf("vec3 BRDF_GGX( const in vec3 lightDir");
    const head = chunk.slice(0, at);
    let body = chunk.slice(at);
    body = body
      .replace(/float D = D_GGX(?:_Anisotropic)?\([^;]*;/g, "vec3 D = glintD( halfDir, normal, alpha );")
      .replace("return F * ( V * D );", "return F * V * D;");
    chunk = head + body;
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\n" + defines)
      .replace("#include <lights_physical_pars_fragment>", GLINT_PARS_FRAGMENT + "\n" + chunk)
      .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nglintSetup( normal );")
      .replace("#include <lights_fragment_maps>", "#include <lights_fragment_maps>\n" + GLINT_ENV_FRAGMENT);
  };
  material.customProgramCacheKey = () => (prevKey ? prevKey() : "") + `+3aglint-${ndf}${worldUv ? "-w" : ""}${env ? "-e" : ""}`;
  material.needsUpdate = true;
  return uniforms;
}

// ---------------------------------------------------------------------------------------------------------------
// JS reference of the same NDF (bit-exact hash, same grid / roulette / compensation), for tests and CPU use.

const U32 = 4294967296;
const _r = new Uint32Array(4);
const _r2 = new Uint32Array(4);

function pcg4d(out, x, y, z, w) {
  let a = (Math.imul(x, 1664525) + 1013904223) >>> 0;
  let b = (Math.imul(y, 1664525) + 1013904223) >>> 0;
  let c = (Math.imul(z, 1664525) + 1013904223) >>> 0;
  let d = (Math.imul(w, 1664525) + 1013904223) >>> 0;
  a = (a + Math.imul(b, d)) >>> 0;
  b = (b + Math.imul(c, a)) >>> 0;
  c = (c + Math.imul(a, b)) >>> 0;
  d = (d + Math.imul(b, c)) >>> 0;
  a = (a ^ (a >>> 16)) >>> 0;
  b = (b ^ (b >>> 16)) >>> 0;
  c = (c ^ (c >>> 16)) >>> 0;
  d = (d ^ (d >>> 16)) >>> 0;
  a = (a + Math.imul(b, d)) >>> 0;
  b = (b + Math.imul(c, a)) >>> 0;
  c = (c + Math.imul(a, b)) >>> 0;
  d = (d + Math.imul(b, c)) >>> 0;
  out[0] = a; out[1] = b; out[2] = c; out[3] = d;
}

function erf(x) {
  const s = Math.sign(x);
  x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}
const gauss1d = (lo, hi, h, s) => 0.5 * (erf(((hi - h) * 0.70710678118) / s) - erf(((lo - h) * 0.70710678118) / s));
const smoothstep = (e0, e1, x) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
};

/**
 * CPU reference of the glinty NDF matching `GLINT_GLSL` (same hash, grid, roulette, compensation).
 * `params`: { density, microRoughness, filterSigma, anisotropy, seed, ndf, colorMix, colorA:[r,g,b], colorB }.
 */
export class GlintNdfReference {
  constructor({
    density = 4e5,
    microRoughness = 0.05,
    filterSigma = 0.5,
    anisotropy = 0,
    seed = 1,
    ndf = "ggx",
    colorMix = 0,
    colorA = [1, 0.25, 0.25],
    colorB = [1, 0.88, 0.25],
  } = {}) {
    this.n0 = Math.sqrt(density);
    this.micro = microRoughness;
    this.filterSigma = filterSigma;
    this.anisotropy = anisotropy;
    this.seed = seed >>> 0;
    this.beckmann = ndf === "beckmann";
    this.colorMix = colorMix;
    this.colorA = colorA;
    this.colorB = colorB;
    this.out = new Float64Array(3);
    this._sum = new Float64Array(3);
    this._u = new Float64Array(2);
  }

  alpha(alpha) {
    return [Math.max(alpha * (1 + this.anisotropy), 1e-3), Math.max(alpha * (1 - this.anisotropy), 1e-3)];
  }

  /** Smooth NDF D(h) in the local frame for `alpha = roughness²`. */
  smoothD(hx, hy, hz, alpha) {
    if (hz <= 0) return 0;
    const [ax, ay] = this.alpha(alpha);
    if (this.beckmann) {
      const sx = hx / (hz * ax), sy = hy / (hz * ay);
      return Math.exp(-(sx * sx + sy * sy)) / (Math.PI * ax * ay * hz * hz * hz * hz);
    }
    const q = (hx * hx) / (ax * ax) + (hy * hy) / (ay * ay) + hz * hz;
    return 1 / (Math.PI * ax * ay * q * q);
  }

  /** T(h): local half vector → U disk coordinates (writes `this._u`). */
  mapT(hx, hy, hz, alpha) {
    const [ax, ay] = this.alpha(alpha);
    const u = this._u;
    if (this.beckmann) {
      const zx = -hx / (ax * hz), zy = -hy / (ay * hz);
      const q = zx * zx + zy * zy;
      if (q < 1e-12) { u[0] = 0; u[1] = 0; return u; }
      const k = Math.sqrt(1 - Math.exp(-q)) / Math.sqrt(q);
      u[0] = zx * k; u[1] = zy * k;
      return u;
    }
    let tx = hx / ax, ty = hy / ay, tz = hz;
    const inv = 1 / Math.hypot(tx, ty, tz);
    tx *= inv; ty *= inv; tz *= inv;
    const k = 1 / Math.sqrt(1 + tz);
    u[0] = tx * k; u[1] = ty * k;
    return u;
  }

  /** T^-1(u): U disk coordinates → local unit normal [x, y, z]. */
  mapTinv(ux, uy, alpha) {
    const [ax, ay] = this.alpha(alpha);
    const r2 = Math.min(ux * ux + uy * uy, 0.999999);
    let x, y, z;
    if (this.beckmann) {
      const q = -Math.log(1 - r2);
      const k = r2 > 1e-12 ? Math.sqrt(q / r2) : 0;
      x = -ax * ux * k; y = -ay * uy * k; z = 1;
    } else {
      z = 1 - r2;
      const k = Math.sqrt(1 + z);
      x = ax * ux * k; y = ay * uy * k;
    }
    const inv = 1 / Math.hypot(x, y, z);
    return [x * inv, y * inv, z * inv];
  }

  /** Footprint from uv screen derivatives (uv per pixel); returns {a,b,c,invDet,norm,level}. */
  footprint(st0x, st0y, st1x, st1y) {
    const sp = this.filterSigma * this.filterSigma;
    const a = sp * (st0x * st0x + st1x * st1x) + 1e-14;
    const b = sp * (st0x * st0y + st1x * st1y);
    const c = sp * (st0y * st0y + st1y * st1y) + 1e-14;
    const det = Math.max(a * c - b * b, 1e-28);
    const half = 0.5 * (a + c);
    const major2 = half + Math.sqrt(Math.max(0.25 * (a - c) * (a - c) + b * b, 0));
    const level = Math.min(Math.max(Math.log2(GLINT_KAPPA * Math.sqrt(major2) * this.n0), 0), GLINT_MAX_LEVEL);
    return { a, b, c, invDet: 1 / det, norm: 1 / (2 * Math.PI * Math.sqrt(det)), level };
  }

  _gather(level, roulette, uvx, uvy, hx, hy, s, fp) {
    const na = 2 ** level;
    const cs = na / this.n0;
    const ca = 2 / na;
    const i0 = Math.floor(uvx / cs), j0 = Math.floor(uvy / cs);
    const a0 = Math.floor((hx + 1) / ca - 0.5), b0 = Math.floor((hy + 1) / ca - 0.5);
    const lox = Math.max(-1, a0 * ca - 1), hix = Math.min(1, (a0 + 2) * ca - 1);
    const loy = Math.max(-1, b0 * ca - 1), hiy = Math.min(1, (b0 + 2) * ca - 1);
    const inside = lox < hix && loy < hiy ? gauss1d(lox, hix, hx, s) * gauss1d(loy, hiy, hy, s) : 0;
    this._comp += roulette * Math.max(gauss1d(-1, 1, hx, s) * gauss1d(-1, 1, hy, s) - inside, 0);
    const invS2 = 1 / (s * s);
    const gaussNorm = invS2 / (2 * Math.PI);
    const lvl = (Math.round(level) * 1048576) >>> 0;
    const sum = this._sum;
    const cm = this.colorMix, cA = this.colorA, cB = this.colorB;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const i = i0 + di, j = j0 + dj;
        for (let db = 0; db <= 1; db++) {
          for (let da = 0; da <= 1; da++) {
            const a = a0 + da, b = b0 + db;
            if (a < 0 || b < 0 || a >= na || b >= na) continue;
            pcg4d(_r, (i + 65536) >>> 0, (j + 65536) >>> 0, (a + 65536 + lvl) >>> 0, (b + 65536 + this.seed) >>> 0);
            const ux = (a + _r[2] / U32) * ca - 1, uy = (b + _r[3] / U32) * ca - 1;
            if (ux * ux + uy * uy > 1) continue;
            pcg4d(_r2, _r[0], _r[1], _r[2], _r[3]);
            const rr = _r2[0] / U32;
            let w = smoothstep(Math.max(0, rr - GLINT_ROULETTE_EPS), Math.min(1, rr + GLINT_ROULETTE_EPS), roulette);
            if (w <= 0) continue;
            const dx = (i + _r[0] / U32) * cs - uvx, dy = (j + _r[1] / U32) * cs - uvy;
            const dux = hx - ux, duy = hy - uy;
            const q = (fp.c * dx * dx - 2 * fp.b * dx * dy + fp.a * dy * dy) * fp.invDet;
            w *= Math.exp(-0.5 * (dux * dux + duy * duy) * invS2) * gaussNorm * Math.exp(-0.5 * q) * fp.norm;
            const rc = _r2[1] / U32;
            for (let k = 0; k < 3; k++) sum[k] += w * (1 - cm + cm * (cA[k] + (cB[k] - cA[k]) * rc));
          }
        }
      }
    }
  }

  /**
   * Filtered glint NDF D̃(uv, h) (per colour channel, in `this.out`) for a local-frame half vector, `alpha = roughness²`
   * and a pixel footprint given by uv screen derivatives. Returns `this.out`.
   */
  evalNdf(uvx, uvy, hx, hy, hz, alpha, st0x, st0y, st1x, st1y) {
    const out = this.out;
    out[0] = out[1] = out[2] = 0;
    const d = this.smoothD(hx, hy, hz, alpha);
    if (d <= 0) return out;
    const u = this.mapT(hx, hy, hz, alpha);
    const fp = this.footprint(st0x, st0y, st1x, st1y);
    const s = Math.min(Math.max(this.micro * Math.sqrt(Math.PI * d), 1e-4), 4);
    const la = Math.floor(fp.level), wb = fp.level - la;
    this._sum[0] = this._sum[1] = this._sum[2] = 0;
    this._comp = 0;
    this._gather(la, 1 - wb, uvx, uvy, u[0], u[1], s, fp);
    if (wb > 0) this._gather(la + 1, wb, uvx, uvy, u[0], u[1], s, fp);
    const rho = 0.25 * this.n0 * this.n0;
    const mSq = Math.max(gauss1d(-1, 1, u[0], s) * gauss1d(-1, 1, u[1], s), 1e-6);
    const cm = this.colorMix;
    for (let k = 0; k < 3; k++) {
      const mean = 1 - cm + cm * 0.5 * (this.colorA[k] + this.colorB[k]);
      out[k] = (d * (this._sum[k] / rho + this._comp * mean)) / mSq;
    }
    return out;
  }
}
