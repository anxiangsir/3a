// Many-light direct lighting with spatiotemporal reservoir resampling on WebGL2 fragment passes.
//
// Implements:
// - ReSTIR DI: B. Bitterli, C. Wyman, M. Pharr, P. Shirley, A. Lefohn, W. Jarosz, "Spatiotemporal reservoir
//   resampling for real-time ray tracing with dynamic direct lighting", ACM TOG 39(4), SIGGRAPH 2020,
//   doi:10.1145/3386569.3392481 — initial RIS over a power-proportional light alias table, visibility reuse,
//   temporal + spatial reservoir reuse. Resampling MIS follows GRIS / the 2023 course notes (Wyman et al.,
//   "A Gentle Introduction to ReSTIR", doi:10.1145/3587423.3595511): generalized balance heuristic with
//   confidence weights, m_i(y) = c_i p̂_i(y) / Σ_j c_j p̂_j(y), every p̂_j evaluated on domain j's own surface
//   (previous frame G-buffer + previous frame lights for temporal reuse).
// - Compatibility-guided neighbor selection: O. Junkins, M. Kettunen, D. Lin, R. Ramamoorthi, C. Wyman,
//   "Compatibility-Guided Neighbor Selection for ReSTIR", HPG 2026 / PACMCGIT 9(4), doi:10.1145/3820024 —
//   K disk taps on an R2 sequence through the concentric map, score h = exp(-|x1-y1|/s) · max(n1·n2, 0)^β (Eq. 15),
//   s = sqrt(Ω d² / π), A-ES weighted reservoir selection of M neighbors, early stop after M scores > 0.5. As in the
//   official code (github.com/orion-junkins/ReSTIR-CGNS, `enableGeometryRejection = true`), the selected
//   neighbors still pass Bitterli's Eq. 7 rejection before reuse (`geometryRejection`, default on).
// - ReSTCV: Z. Shi, C. Wu, L. Wu, K. Xu, "Spatio-Temporal Control Variates with ReSTIR for Real-Time
//   Rendering", SIGGRAPH 2026, doi:10.1145/3799902.3811113 — each reservoir carries a color estimate F_i,
//   updated by the temporal (Eq. 6) and spatial (Eq. 8) compositing of "from-j" estimators
//   α_ij F_j + <F_i - α_ij F_j> (Eq. 7) whose difference term is the reservoir-sample estimator of Eq. 10
//   with confidence × target MIS (Eq. 11); α_ij = min(ρ_i / ρ_j, 2) per channel (Eq. 9); compositing weights
//   q_j = confidence (capped at 20), q_init = 1. For direct light, ReSTCV runs on the diffuse (non-glossy)
//   auxiliary D̃_i and the glossy remainder is added from the reservoir sample (paper §5.3 "Direct illumination").
//   Implemented from the paper text (official code is BSD-3, nothing copied).
//
// MIS / bias handling (documented choice): initial RIS uses the unshadowed luminance target and then tests the
// chosen sample's visibility (Bitterli's visibility reuse, occluded → W = 0). Every reuse step then uses the
// visibility-including target p̂·V: temporal reuse is a two-domain confidence-weighted balance heuristic, spatial
// reuse is defensive pairwise MIS with confidence weights (course notes §7; same form as the official CGNS /
// ReSTIR PT SpatialResampling pass), both tracing exactly the cross-pixel shadow rays
// V_c(y_j), V_j(y_c). This makes the estimator unbiased for static geometry (the previous frame's visibility is
// traced against the current BVH) and lets shading and ReSTCV reuse those rays (no extra rays for R3).
// Light model matches three.js MeshStandardMaterial with VfxExtras' unitless falloff:
// L = (albedo(1-metal)/π + GGX) · cosθ · emission · (1 - saturate(d²/r²))^exponent.
import * as THREE from "three";
import { Pass, FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { GPU_SCENE_BVH_GLSL } from "./GpuSceneBVH.js";

const LIGHT_TEXELS = 3;
const MAX_SPATIAL_NEIGHBORS = 8;
const _color = new THREE.Color();
const _vec = new THREE.Vector3();

const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * Light list for the many-light passes: stable slots (so temporal reuse can follow a light by index), current
 * and previous-frame float textures (`3 x capacity` RGBA: position+radius, emission+exponent, alias entry),
 * and a power-proportional Vose alias table rebuilt on `commit()`. Emission is linear RGB radiance scale
 * (color x intensity), radius is the falloff cutoff, exponent the unitless falloff exponent.
 */
export class ManyLightBuffer {
  constructor(capacity = 1024) {
    this.capacity = capacity;
    this.staging = new Float32Array(capacity * 8);
    this.count = 0;
    this.lightCount = 0;
    this.prevLightCount = 0;
    this.powerSum = 0;
    this._power = new Float64Array(capacity);
    this._scaled = new Float64Array(capacity);
    this._small = new Int32Array(capacity);
    this._large = new Int32Array(capacity);
    this._free = new Int32Array(capacity);
    this._freeCount = 0;
    this._used = new Uint8Array(capacity);
    this._make = () => {
      const t = new THREE.DataTexture(new Float32Array(LIGHT_TEXELS * capacity * 4), LIGHT_TEXELS, capacity, THREE.RGBAFormat, THREE.FloatType);
      t.minFilter = t.magFilter = THREE.NearestFilter;
      t.generateMipmaps = false;
      t.needsUpdate = true;
      return t;
    };
    this.texture = this._make();
    this.prevTexture = this._make();
  }

  /** Reserves a stable slot (or -1 when full). Slots of released lights are recycled. */
  allocate() {
    let i = -1;
    if (this._freeCount > 0) i = this._free[--this._freeCount];
    else if (this.count < this.capacity) i = this.count++;
    if (i < 0) return -1;
    this._used[i] = 1;
    this.set(i, 0, 0, 0, 0, 0, 0, 0, 1);
    return i;
  }

  /** Frees a slot from `allocate()`; its light goes dark. */
  release(i) {
    if (i < 0 || i >= this.capacity || !this._used[i]) return;
    this._used[i] = 0;
    this.set(i, 0, 0, 0, 0, 0, 0, 0, 1);
    this._free[this._freeCount++] = i;
  }

  /** Writes light `i`: world position, cutoff radius, linear emission rgb, falloff exponent. */
  set(i, x, y, z, radius, r, g, b, exponent = 2) {
    const o = i * 8;
    const s = this.staging;
    s[o] = x; s[o + 1] = y; s[o + 2] = z; s[o + 3] = radius;
    s[o + 4] = r; s[o + 5] = g; s[o + 6] = b; s[o + 7] = exponent;
    if (i >= this.count) this.count = i + 1;
  }

  /**
   * Replaces all lights from plain descriptors `{ position: Vector3|[x,y,z], radius, color: Color|[r,g,b],
   * intensity = 1, exponent = 2 }` or three.js `PointLight`s (distance → radius, -decay → exponent when the
   * VfxExtras unitless falloff is in use).
   */
  setFromArray(list) {
    this._freeCount = 0;
    this._used.fill(0);
    this.count = 0;
    const n = Math.min(list.length, this.capacity);
    for (let i = 0; i < n; i++) {
      const L = list[i];
      const p = L.isLight ? L.getWorldPosition(_vec) : L.position;
      const px = p.isVector3 ? p.x : p[0], py = p.isVector3 ? p.y : p[1], pz = p.isVector3 ? p.z : p[2];
      const k = L.intensity ?? 1;
      let r, g, b;
      if (Array.isArray(L.color)) [r, g, b] = L.color;
      else { _color.copy(L.color ?? _color.setRGB(1, 1, 1)); r = _color.r; g = _color.g; b = _color.b; }
      const radius = L.isLight ? (L.distance || 1e3) : L.radius;
      const exponent = L.isLight ? (L.decay < 0 ? -L.decay : 2) : (L.exponent ?? 2);
      this._used[i] = 1;
      this.set(i, px, py, pz, radius, r * k, g * k, b * k, exponent);
    }
    this.count = n;
    return this;
  }

  /**
   * Publishes the staged lights: the previous current texture becomes `prevTexture`, the staged data and a
   * power-proportional alias table (power ≈ luminance x radius²) are uploaded into `texture`.
   */
  commit() {
    const t = this.prevTexture;
    this.prevTexture = this.texture;
    this.texture = t;
    this.prevLightCount = this.lightCount;
    const n = this.count;
    const d = t.image.data;
    const s = this.staging;
    const P = this._power;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 8, q = i * 12;
      d[q] = s[o]; d[q + 1] = s[o + 1]; d[q + 2] = s[o + 2]; d[q + 3] = s[o + 3];
      d[q + 4] = s[o + 4]; d[q + 5] = s[o + 5]; d[q + 6] = s[o + 6]; d[q + 7] = s[o + 7];
      const p = s[o + 3] > 0 ? Math.max(0, lum(s[o + 4], s[o + 5], s[o + 6])) * s[o + 3] * s[o + 3] : 0;
      P[i] = p;
      sum += p;
    }
    this.powerSum = sum;
    this.lightCount = sum > 0 ? n : 0;
    if (sum > 0) this._buildAlias(n, sum, d);
    t.needsUpdate = true;
  }

  // Vose alias method; texel 2 of each row = (acceptProbability, aliasIndex, pdf, 0).
  _buildAlias(n, sum, d) {
    const P = this._power, S = this._scaled, small = this._small, large = this._large;
    let ns = 0, nl = 0;
    for (let i = 0; i < n; i++) {
      S[i] = (P[i] * n) / sum;
      d[i * 12 + 10] = P[i] / sum;
      d[i * 12 + 11] = 0;
      if (S[i] < 1) small[ns++] = i;
      else large[nl++] = i;
    }
    while (ns > 0 && nl > 0) {
      const a = small[--ns];
      const b = large[--nl];
      d[a * 12 + 8] = S[a];
      d[a * 12 + 9] = b;
      S[b] = S[b] + S[a] - 1;
      if (S[b] < 1) small[ns++] = b;
      else large[nl++] = b;
    }
    while (nl > 0) { const b = large[--nl]; d[b * 12 + 8] = 1; d[b * 12 + 9] = b; }
    while (ns > 0) { const a = small[--ns]; d[a * 12 + 8] = 1; d[a * 12 + 9] = a; }
  }

  dispose() {
    this.texture.dispose();
    this.prevTexture.dispose();
  }
}

const GBUFFER_VERT = /* glsl */ `
#include <common>
#include <batching_pars_vertex>
#include <color_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
void main() {
  #include <color_vertex>
  #include <morphinstance_vertex>
  #include <morphcolor_vertex>
  #include <batching_vertex>
  #include <beginnormal_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vec4 wp = vec4(transformed, 1.0);
  #ifdef USE_BATCHING
  wp = batchingMatrix * wp;
  #endif
  #ifdef USE_INSTANCING
  wp = instanceMatrix * wp;
  #endif
  vWorldPos = (modelMatrix * wp).xyz;
  vWorldNormal = inverseTransformDirection(transformedNormal, viewMatrix);
}`;

const GBUFFER_FRAG = /* glsl */ `
#include <color_pars_fragment>
uniform vec3 uColor;
uniform float uRoughness;
uniform float uMetalness;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
layout(location = 0) out vec4 gPosition;
layout(location = 1) out vec4 gNormal;
layout(location = 2) out vec4 gAlbedo;
void main() {
  vec3 n = normalize(vWorldNormal);
  if (!gl_FrontFacing) n = -n;
  vec3 albedo = uColor;
  #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
  albedo *= vColor.rgb;
  #endif
  gPosition = vec4(vWorldPos, max(distance(vWorldPos, cameraPosition), 1e-6));
  gNormal = vec4(n, uRoughness);
  gAlbedo = vec4(albedo, uMetalness);
}`;

/**
 * MRT G-buffer of a regular three.js scene: world position + camera distance, world normal (facing the
 * camera) + roughness, linear albedo + metalness. Each mesh material is temporarily swapped for a cached
 * G-buffer `ShaderMaterial` (instancing, skinning, morphs, vertex/instance colors supported; texture maps are
 * not sampled, matching `GpuSceneBVH`). Non-opaque materials, points, lines and sprites are skipped. Keeps the
 * previous frame's target and camera (`prevViewProjection`, `prevCameraPosition`) for reprojection.
 */
export class ReSTIRGBuffer {
  constructor(width, height, { defaultRoughness = 0.6 } = {}) {
    this.defaultRoughness = defaultRoughness;
    this.width = 0;
    this.height = 0;
    this.current = null;
    this.previous = null;
    this.viewProjection = new THREE.Matrix4();
    this.prevViewProjection = new THREE.Matrix4();
    this.cameraPosition = new THREE.Vector3();
    this.prevCameraPosition = new THREE.Vector3();
    this.frame = 0;
    this._cache = new WeakMap();
    this._arrayCache = new WeakMap();
    this._materials = []; // every cached override material, for dispose()
    this._swapObjects = [];
    this._swapMaterials = [];
    this._hidden = [];
    this._clear = new THREE.Color();
    this._visit = (o) => this._swapIn(o);
    this.setSize(width, height);
  }

  setSize(width, height) {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.current?.dispose();
    this.previous?.dispose();
    const make = () => new THREE.WebGLRenderTarget(width, height, {
      count: 3, type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthBuffer: true, generateMipmaps: false,
    });
    this.current = make();
    this.previous = make();
    this.frame = 0;
  }

  _material(src) {
    let m = this._cache.get(src);
    if (!m) {
      m = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        uniforms: {
          uColor: { value: src.color ?? new THREE.Color(1, 1, 1) },
          uRoughness: { value: this.defaultRoughness },
          uMetalness: { value: 0 },
        },
        vertexShader: GBUFFER_VERT,
        fragmentShader: GBUFFER_FRAG,
        vertexColors: !!src.vertexColors,
        side: src.side,
      });
      this._cache.set(src, m);
      this._materials.push(m);
    }
    m.uniforms.uRoughness.value = src.roughness ?? this.defaultRoughness;
    m.uniforms.uMetalness.value = src.metalness ?? 0;
    m.side = src.side;
    return m;
  }

  _opaque(m) {
    return m && m.visible !== false && !m.transparent && m.colorWrite !== false && !m.isPointsMaterial && !m.isLineBasicMaterial && !m.isSpriteMaterial;
  }

  _swapIn(o) {
    const objs = this._swapObjects, mats = this._swapMaterials, hidden = this._hidden;
    if (o.isMesh) {
      const src = o.material;
      if (Array.isArray(src)) {
        let arr = this._arrayCache.get(src);
        if (!arr) { arr = new Array(src.length); this._arrayCache.set(src, arr); }
        let any = false;
        for (let i = 0; i < src.length; i++) any = any || this._opaque(src[i]);
        if (!any) { hidden.push(o); return; }
        for (let i = 0; i < src.length; i++) arr[i] = this._material(src[i]);
        objs.push(o); mats.push(src); o.material = arr;
      } else if (this._opaque(src)) {
        objs.push(o); mats.push(src); o.material = this._material(src);
      } else hidden.push(o);
    } else if (o.isPoints || o.isLine || o.isSprite) hidden.push(o);
  }

  /** Renders the G-buffer of `scene` seen by `camera`; the old `current` becomes `previous`. */
  render(renderer, scene, camera) {
    const t = this.previous;
    this.previous = this.current;
    this.current = t;
    this.prevViewProjection.copy(this.viewProjection);
    this.prevCameraPosition.copy(this.cameraPosition);
    camera.updateMatrixWorld();
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.cameraPosition.setFromMatrixPosition(camera.matrixWorld);
    if (this.frame === 0) {
      this.prevViewProjection.copy(this.viewProjection);
      this.prevCameraPosition.copy(this.cameraPosition);
    }

    const objs = this._swapObjects, mats = this._swapMaterials, hidden = this._hidden;
    objs.length = 0; mats.length = 0; hidden.length = 0;
    scene.traverseVisible(this._visit);
    for (const o of hidden) o.visible = false;
    const bg = scene.background, fog = scene.fog;
    scene.background = null; scene.fog = null;
    const prevTarget = renderer.getRenderTarget();
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this._clear);
    const autoClear = renderer.autoClear;
    const shadowAuto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.current);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.autoClear = false;
    renderer.render(scene, camera);
    renderer.shadowMap.autoUpdate = shadowAuto;
    renderer.autoClear = autoClear;
    renderer.setClearColor(this._clear, prevAlpha);
    renderer.setRenderTarget(prevTarget);
    scene.background = bg; scene.fog = fog;
    for (let i = 0; i < objs.length; i++) objs[i].material = mats[i];
    for (const o of hidden) o.visible = true;
    objs.length = 0; mats.length = 0; hidden.length = 0;
    this.frame++;
  }

  dispose() {
    this.current?.dispose();
    this.previous?.dispose();
    for (const m of this._materials) m.dispose();
    this._materials.length = 0;
    this._cache = new WeakMap();
    this._arrayCache = new WeakMap();
  }
}

/**
 * Shared GLSL of the ReSTIR passes: pass uniforms, PCG random numbers, G-buffer surface loading, light texture
 * access and alias sampling, the three.js-matching BRDF / light terms, and both neighbor selections
 * (Bitterli 2020 random-in-disk with normal/depth rejection, Junkins 2026 compatibility-guided A-ES).
 */
export const RESTIR_COMMON_GLSL = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D; precision highp usampler2D;
#define RS_PI 3.141592653589793
#define RS_MAXN ${MAX_SPATIAL_NEIGHBORS}
uniform vec2 uSize;
uniform uint uFrame;
uniform uint uSeed;
uniform sampler2D uPos; uniform sampler2D uNrm; uniform sampler2D uAlb;
uniform sampler2D uPrevPos; uniform sampler2D uPrevNrm; uniform sampler2D uPrevAlb;
uniform sampler2D uLights; uniform sampler2D uPrevLights;
uniform int uLightCount; uniform int uPrevLightCount;
uniform vec3 uCamPos; uniform vec3 uPrevCamPos;
uniform mat4 uPrevViewProj;

uint rsHash(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float rsRand(inout uint s) { s = rsHash(s); return float(s >> 8u) * (1.0 / 16777216.0); }
uint rsSeed(ivec2 px, uint salt) { return rsHash(uint(px.x) ^ rsHash(uint(px.y) ^ rsHash(uFrame ^ rsHash(uSeed ^ salt)))); }

struct RsSurface { vec3 pos; float depth; vec3 n; float rough; vec3 albedo; float metal; vec3 view; };
bool rsInside(ivec2 p) { return p.x >= 0 && p.y >= 0 && p.x < int(uSize.x) && p.y < int(uSize.y); }
bool rsLoadFrom(sampler2D P, sampler2D N, sampler2D A, ivec2 px, vec3 cam, out RsSurface s) {
  vec4 p = texelFetch(P, px, 0);
  s.pos = p.xyz; s.depth = p.w; s.n = vec3(0.0, 1.0, 0.0); s.rough = 1.0; s.albedo = vec3(0.0); s.metal = 0.0; s.view = vec3(0.0, 1.0, 0.0);
  if (p.w <= 0.0) return false;
  vec4 n = texelFetch(N, px, 0);
  vec4 a = texelFetch(A, px, 0);
  s.n = normalize(n.xyz); s.rough = n.w; s.albedo = a.rgb; s.metal = a.w;
  s.view = normalize(cam - p.xyz);
  return true;
}
bool rsLoad(ivec2 px, out RsSurface s) { return rsLoadFrom(uPos, uNrm, uAlb, px, uCamPos, s); }
bool rsLoadPrev(ivec2 px, out RsSurface s) { return rsLoadFrom(uPrevPos, uPrevNrm, uPrevAlb, px, uPrevCamPos, s); }
vec3 rsDiffuseAlbedo(RsSurface s) { return s.albedo * (1.0 - s.metal); }

float rsLum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

struct RsLight { vec3 pos; float radius; vec3 emission; float exponent; };
RsLight rsLight(sampler2D t, int i) {
  vec4 a = texelFetch(t, ivec2(0, i), 0);
  vec4 b = texelFetch(t, ivec2(1, i), 0);
  RsLight L; L.pos = a.xyz; L.radius = a.w; L.emission = b.rgb; L.exponent = b.a;
  return L;
}
int rsSampleLight(sampler2D t, int count, inout uint seed, out float pdf) {
  int i = min(int(rsRand(seed) * float(count)), count - 1);
  vec4 e = texelFetch(t, ivec2(2, i), 0);
  int j = rsRand(seed) < e.x ? i : int(e.y);
  pdf = texelFetch(t, ivec2(2, j), 0).z;
  return j;
}

// three.js BRDF_GGX pieces (MeshStandardMaterial direct lighting).
vec3 rsFresnel(vec3 f0, float vh) { float f = exp2((-5.55473 * vh - 6.98316) * vh); return f0 * (1.0 - f) + f; }
float rsVis(float a, float nl, float nv) {
  float a2 = a * a;
  float gv = nl * sqrt(a2 + (1.0 - a2) * nv * nv);
  float gl = nv * sqrt(a2 + (1.0 - a2) * nl * nl);
  return 0.5 / max(gv + gl, 1e-6);
}
float rsD(float a, float nh) { float a2 = a * a; float d = nh * nh * (a2 - 1.0) + 1.0; return a2 / (RS_PI * d * d); }
// Outgoing radiance factors for unit incident radiance from direction l (cosine included).
void rsBrdf(RsSurface s, vec3 l, out vec3 diff, out vec3 spec) {
  float nl = dot(s.n, l);
  diff = vec3(0.0); spec = vec3(0.0);
  if (nl <= 0.0) return;
  float nv = clamp(dot(s.n, s.view), 1e-4, 1.0);
  vec3 h = normalize(l + s.view);
  float nh = clamp(dot(s.n, h), 0.0, 1.0);
  float vh = clamp(dot(s.view, h), 0.0, 1.0);
  float r = clamp(max(s.rough, 0.0525), 0.0, 1.0);
  float a = r * r;
  vec3 f0 = mix(vec3(0.04), s.albedo, s.metal);
  diff = rsDiffuseAlbedo(s) * (nl / RS_PI);
  spec = rsFresnel(f0, vh) * (rsVis(a, nl, nv) * rsD(a, nh) * nl);
}
// Unshadowed diffuse / glossy contribution of light L at surface s.
void rsLightTerms(RsSurface s, RsLight L, out vec3 diff, out vec3 spec) {
  diff = vec3(0.0); spec = vec3(0.0);
  vec3 d = L.pos - s.pos;
  float d2 = dot(d, d);
  float r2 = L.radius * L.radius;
  if (d2 >= r2 || d2 < 1e-10) return;
  vec3 E = L.emission * pow(1.0 - d2 / r2, L.exponent);
  rsBrdf(s, d * inversesqrt(d2), diff, spec);
  diff *= E; spec *= E;
}
float rsTarget(RsSurface s, RsLight L) { vec3 a, b; rsLightTerms(s, L, a, b); return rsLum(a + b); }

// ---- spatial neighbor selection ----
uniform int uNeighborMode;     // 0 = Bitterli random disk + rejection, 1 = compatibility-guided (Junkins 2026)
uniform int uNeighbors;        // M reused neighbors
uniform float uRadius;         // R in pixels
uniform int uCandidates;       // K compatibility taps
uniform float uOmega;          // Ω (sr)
uniform float uBeta;           // β
uniform int uEarlyStop;
uniform int uGeometryRejection; // also apply Eq. 7 to compatibility-selected neighbors (official code option)

bool rsBitterliCompatible(RsSurface s, RsSurface q) {
  return dot(s.n, q.n) >= 0.5 && abs(q.depth - s.depth) < 0.1 * s.depth; // Junkins 2026 Eq. 7
}
vec2 rsConcentric(vec2 u) {
  vec2 o = 2.0 * u - 1.0;
  if (o.x == 0.0 && o.y == 0.0) return vec2(0.0);
  float r, th;
  if (abs(o.x) > abs(o.y)) { r = o.x; th = 0.25 * RS_PI * (o.y / o.x); }
  else { r = o.y; th = 0.5 * RS_PI - 0.25 * RS_PI * (o.x / o.y); }
  return r * vec2(cos(th), sin(th));
}
float rsCompatibility(RsSurface s, RsSurface q) {
  float sc = sqrt(uOmega * s.depth * s.depth / RS_PI);
  float hp = exp(-length(q.pos - s.pos) / sc);
  return hp * pow(max(dot(s.n, q.n), 0.0), uBeta);
}
int rsSelectNeighbors(RsSurface s, ivec2 px, inout uint seed, out ivec2 nb[RS_MAXN]) {
  int n = 0;
  for (int k = 0; k < RS_MAXN; k++) nb[k] = ivec2(-1);
  if (uNeighborMode == 0) {
    for (int k = 0; k < RS_MAXN; k++) {
      if (k >= uNeighbors) break;
      float r = uRadius * sqrt(rsRand(seed));
      float th = 2.0 * RS_PI * rsRand(seed);
      ivec2 q = px + ivec2(round(r * vec2(cos(th), sin(th))));
      if (q == px || !rsInside(q)) continue;
      RsSurface sq;
      if (!rsLoad(q, sq) || !rsBitterliCompatible(s, sq)) continue;
      nb[n++] = q;
    }
    return n;
  }
  // A-ES weighted reservoir sampling (Efraimidis): keep the M largest keys log(u) / h.
  float keys[RS_MAXN];
  for (int k = 0; k < RS_MAXN; k++) keys[k] = -1e30;
  vec2 start = vec2(rsRand(seed), rsRand(seed));
  int good = 0;
  int M = min(uNeighbors, RS_MAXN);
  for (int k = 0; k < 64; k++) {
    if (k >= uCandidates) break;
    vec2 u = fract(start + float(k) * vec2(0.7548776662466927, 0.5698402909980532));
    ivec2 q = px + ivec2(round(rsConcentric(u) * uRadius));
    if (q == px || !rsInside(q)) continue;
    RsSurface sq;
    if (!rsLoad(q, sq)) continue;
    float h = rsCompatibility(s, sq);
    if (h <= 0.0) continue;
    bool dup = false;
    for (int j = 0; j < RS_MAXN; j++) if (j < M && nb[j] == q) dup = true;
    if (dup) continue;
    float key = log(max(rsRand(seed), 1e-12)) / h;
    int lo = 0;
    for (int j = 1; j < RS_MAXN; j++) if (j < M && keys[j] < keys[lo]) lo = j;
    if (key > keys[lo]) { keys[lo] = key; nb[lo] = q; }
    if (h > 0.5) good++;
    if (uEarlyStop != 0 && good > M) break;
  }
  // Compact selected entries.
  for (int k = 0; k < RS_MAXN; k++) {
    if (k >= M) break;
    if (nb[k].x < 0) continue;
    ivec2 t = nb[k];
    nb[k] = ivec2(-1);
    if (uGeometryRejection != 0) {
      RsSurface sq;
      rsLoad(t, sq);
      if (!rsBitterliCompatible(s, sq)) continue;
    }
    nb[n++] = t;
  }
  return n;
}

// Previous-frame pixel of a world position (or -1 when off screen).
ivec2 rsReproject(vec3 p) {
  vec4 c = uPrevViewProj * vec4(p, 1.0);
  if (c.w <= 0.0) return ivec2(-1);
  vec2 uv = c.xy / c.w * 0.5 + 0.5;
  ivec2 q = ivec2(floor(uv * uSize));
  return rsInside(q) ? q : ivec2(-1);
}
vec3 rsAlpha(RsSurface i, RsSurface j) {
  vec3 ri = rsDiffuseAlbedo(i), rj = rsDiffuseAlbedo(j);
  return vec3(
    rj.x > 1e-4 ? min(ri.x / rj.x, 2.0) : 0.0,
    rj.y > 1e-4 ? min(ri.y / rj.y, 2.0) : 0.0,
    rj.z > 1e-4 ? min(ri.z / rj.z, 2.0) : 0.0);
}
`;

const FSQ_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const HEADER = (extra = "") => `${RESTIR_COMMON_GLSL}\n${GPU_SCENE_BVH_GLSL}\n${extra}\n`;

// Initial RIS over `uInitialCandidates` alias-sampled lights with the unshadowed target, then Bitterli's visibility
// test of the chosen sample: occluded → W = 0, which makes W an unbiased contribution weight for the
// visibility-including target p̂·V used by every later reuse step (so a reservoir with W > 0 is always visible
// from its own pixel and needs no further shadow ray there).
const DI_INITIAL = /* glsl */ `
uniform int uInitialCandidates;
uniform int uCV;
layout(location = 0) out vec4 oRes;
layout(location = 1) out vec4 oF;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  oRes = vec4(-1.0, 0.0, 1.0, 0.0);
  oF = vec4(0.0);
  RsSurface s;
  if (!rsLoad(px, s)) { oRes.z = 0.0; return; }
  uint seed = rsSeed(px, 0x1234u);
  float wSum = 0.0, pY = 0.0;
  int y = -1;
  for (int m = 0; m < 256; m++) {
    if (m >= uInitialCandidates || uLightCount == 0) break;
    float pdf;
    int i = rsSampleLight(uLights, uLightCount, seed, pdf);
    if (pdf <= 0.0) continue;
    float ph = rsTarget(s, rsLight(uLights, i));
    float w = ph / pdf;
    wSum += w;
    if (w > 0.0 && rsRand(seed) * wSum < w) { y = i; pY = ph; }
  }
  if (y < 0) return;
  RsLight L = rsLight(uLights, y);
  float W = sceneVisible(s.pos, s.n, L.pos) ? wSum / (float(uInitialCandidates) * pY) : 0.0;
  oRes = vec4(float(y), W, 1.0, 0.0);
  if (uCV != 0 && W > 0.0) {
    vec3 d, g;
    rsLightTerms(s, L, d, g);
    oF = vec4(d * W, 1.0);
  }
}`;

// Visibility-including target p̂·V of light L at s. `knownVisible` skips the shadow ray (the reservoir's own
// sample, W > 0). `dv` receives the diffuse auxiliary D̃ (non-glossy part, visibility applied) for ReSTCV.
const DI_TARGET_GLSL = /* glsl */ `
float rsTargetV(RsSurface s, RsLight L, bool knownVisible, out vec3 dv) {
  vec3 d, g;
  rsLightTerms(s, L, d, g);
  float p = rsLum(d + g);
  dv = vec3(0.0);
  if (p <= 0.0) return 0.0;
  if (!knownVisible && !sceneVisible(s.pos, s.n, L.pos)) return 0.0;
  dv = d;
  return p;
}`;

const DI_TEMPORAL = /* glsl */ `
uniform sampler2D uInRes; uniform sampler2D uInF;
uniform sampler2D uHistRes; uniform sampler2D uHistF;
uniform float uMaxConfidence;
uniform int uReproject;
uniform int uCV;
layout(location = 0) out vec4 oRes;
layout(location = 1) out vec4 oF;
${DI_TARGET_GLSL}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 r0 = texelFetch(uInRes, px, 0);
  vec4 F0 = texelFetch(uInF, px, 0);
  oRes = r0; oF = F0;
  RsSurface s;
  if (!rsLoad(px, s)) return;
  ivec2 q = uReproject != 0 ? rsReproject(s.pos) : px;
  if (q.x < 0) return;
  RsSurface sp;
  if (!rsLoadPrev(q, sp)) return;
  if (dot(s.n, sp.n) < 0.9063 || abs(sp.depth - distance(s.pos, uPrevCamPos)) > 0.1 * sp.depth) return;
  vec4 rp = texelFetch(uHistRes, q, 0);
  float c0 = r0.z, cp = min(rp.z, uMaxConfidence);
  if (cp <= 0.0) return;
  int y0 = int(r0.x), yp = int(rp.x);
  bool has0 = y0 >= 0 && r0.y > 0.0, hasP = yp >= 0 && rp.y > 0.0;
  // p̂·V of both samples in both domains; the previous domain uses the previous surface and lights (its
  // visibility is traced against the current BVH). Own samples are known visible.
  vec3 d0c = vec3(0.0), d0p = vec3(0.0), dpc = vec3(0.0), dpp = vec3(0.0);
  float p0c = 0.0, p0p = 0.0, ppc = 0.0, ppp = 0.0;
  if (has0) {
    p0c = rsTargetV(s, rsLight(uLights, y0), true, d0c);
    if (y0 < uPrevLightCount) p0p = rsTargetV(sp, rsLight(uPrevLights, y0), false, d0p);
  }
  if (hasP) {
    if (yp < uLightCount) ppc = rsTargetV(s, rsLight(uLights, yp), false, dpc);
    ppp = rsTargetV(sp, rsLight(uPrevLights, yp), true, dpp);
  }
  // Two-domain balance heuristic with confidence weights (GRIS).
  float m0 = c0 * p0c > 0.0 ? c0 * p0c / (c0 * p0c + cp * p0p) : 0.0;
  float mp = cp * ppp > 0.0 ? cp * ppp / (c0 * ppc + cp * ppp) : 0.0;
  float w0 = m0 * p0c * r0.y;
  float wp = mp * ppc * rp.y;
  float wSum = w0 + wp;
  uint seed = rsSeed(px, 0x7e3au);
  bool takeP = wSum > 0.0 && rsRand(seed) * wSum < wp;
  float pY = takeP ? ppc : p0c;
  int y = takeP ? yp : y0;
  if (uCV != 0) {
    // ReSTCV temporal control variate (Eqs. 6, 7, 10, 11) on the diffuse auxiliary D̃; q_init = 1, q_prev = c_prev.
    vec3 alpha = rsAlpha(s, sp);
    vec3 Fp = texelFetch(uHistF, q, 0).rgb;
    vec3 diff = m0 * r0.y * (d0c - alpha * d0p) + mp * rp.y * (dpc - alpha * dpp);
    vec3 Fij = alpha * Fp + diff;
    oF = vec4((c0 * F0.rgb + cp * Fij) / (c0 + cp), 1.0);
  }
  oRes = vec4(float(y), pY > 0.0 ? wSum / pY : 0.0, c0 + cp, 0.0);
}`;

// Spatial reuse with defensive pairwise MIS and confidence weights, as in the official CGNS / ReSTIR PT code
// (SpatialResampling.rt.slang): canonical pixel c, k neighbors,
//   m_j(y_j) = 1/(k+1) · c_j p̂_j / (c_j p̂_j + (c_c/k) p̂_c),
//   m_c(y_c) = 1/(k+1) · [1 + Σ_j (c_c/k) p̂_c / ((c_c/k) p̂_c + c_j p̂_j)]   (Σ m = 1 for every y).
// The extra defensive "1" keeps the canonical (temporally converged) sample from being diluted by partially
// compatible neighbors. It needs exactly V_c(y_j) and V_j(y_c) per neighbor — the same shifts ReSTCV's difference
// estimator uses. Output confidence is c_c + Σ c_j.
const DI_SPATIAL = /* glsl */ `
uniform sampler2D uInRes; uniform sampler2D uInF;
uniform int uCV;
uniform uint uPassSalt;
layout(location = 0) out vec4 oRes;
layout(location = 1) out vec4 oF;
${DI_TARGET_GLSL}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 rc = texelFetch(uInRes, px, 0);
  vec4 Fc = texelFetch(uInF, px, 0);
  oRes = rc; oF = Fc;
  RsSurface s;
  if (!rsLoad(px, s)) return;
  uint seed = rsSeed(px, 0x51a7u ^ uPassSalt);
  ivec2 nb[RS_MAXN];
  int k = rsSelectNeighbors(s, px, seed, nb);
  if (k == 0) return;
  int yc = int(rc.x);
  bool hasC = yc >= 0 && rc.y > 0.0;
  RsLight Lc = rsLight(uLights, max(yc, 0));
  vec3 dcc = vec3(0.0);
  float pcc = hasC ? rsTargetV(s, Lc, true, dcc) : 0.0;
  hasC = hasC && pcc > 0.0;
  float cc = rc.z, C = rc.z;
  for (int j = 0; j < RS_MAXN; j++) { if (j >= k) break; C += texelFetch(uInRes, nb[j], 0).z; }
  float ccK = cc / float(k);
  float wSum = 0.0, pY = 0.0, mC = 0.0;
  int Y = -1;
  vec3 acc = cc * Fc.rgb;
  float qSum = cc;
  for (int j = 0; j < RS_MAXN; j++) {
    if (j >= k) break;
    RsSurface sj;
    rsLoad(nb[j], sj);
    vec4 rj = texelFetch(uInRes, nb[j], 0);
    float cj = rj.z;
    int yj = int(rj.x);
    bool hasJ = yj >= 0 && rj.y > 0.0;
    RsLight Lj = rsLight(uLights, max(yj, 0));
    vec3 djj = vec3(0.0), dcj = vec3(0.0), djc = vec3(0.0);
    float pjj = hasJ ? rsTargetV(sj, Lj, true, djj) : 0.0;
    float pcj = hasJ ? rsTargetV(s, Lj, false, dcj) : 0.0;
    float pjc = hasC ? rsTargetV(sj, Lc, false, djc) : 0.0;
    float pij = 1.0 / float(k + 1);
    if (hasC) mC += pij * ccK * pcc / (ccK * pcc + cj * pjc);
    if (pcj > 0.0) {
      float w = pij * cj * pjj / (ccK * pcj + cj * pjj) * pcj * rj.y;
      wSum += w;
      if (rsRand(seed) * wSum < w) { Y = yj; pY = pcj; }
    }
    if (uCV != 0) {
      // ReSTCV "from-j" estimator α F_j + <F_c - α F_j> (Eqs. 7, 10, 11) with q_j = c_j.
      vec3 alpha = rsAlpha(s, sj);
      vec3 diff = vec3(0.0);
      if (hasC) diff += cc * pcc / (cc * pcc + cj * pjc) * rc.y * (dcc - alpha * djc);
      if (hasJ && pjj > 0.0) diff += cj * pjj / (cc * pcj + cj * pjj) * rj.y * (dcj - alpha * djj);
      acc += cj * (alpha * texelFetch(uInF, nb[j], 0).rgb + diff);
      qSum += cj;
    }
  }
  mC += 1.0 / float(k + 1);
  if (hasC && pcc > 0.0) {
    float w = mC * pcc * rc.y;
    wSum += w;
    if (rsRand(seed) * wSum < w) { Y = yc; pY = pcc; }
  }
  if (uCV != 0) oF = vec4(acc / max(qSum, 1e-6), 1.0);
  oRes = vec4(float(Y), pY > 0.0 ? wSum / pY : 0.0, C, 0.0);
}`;

const DI_SHADE = /* glsl */ `
uniform sampler2D uInRes; uniform sampler2D uInF;
uniform int uCV;
layout(location = 0) out vec4 oColor;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  oColor = vec4(0.0, 0.0, 0.0, 1.0);
  RsSurface s;
  if (!rsLoad(px, s)) return;
  vec4 r = texelFetch(uInRes, px, 0);
  // ReSTCV: diffuse part from the accumulated estimate F, glossy remainder <D - D̃> from the reservoir sample.
  vec3 base = uCV != 0 ? texelFetch(uInF, px, 0).rgb : vec3(0.0);
  int y = int(r.x);
  // W > 0 implies the sample is visible from this pixel (visibility is part of every target), so no ray here.
  if (y >= 0 && r.y > 0.0 && y < uLightCount) {
    vec3 d, g;
    rsLightTerms(s, rsLight(uLights, y), d, g);
    base += (uCV != 0 ? g : d + g) * r.y;
  }
  oColor = vec4(base, 1.0);
}`;

const DI_REFERENCE = /* glsl */ `
uniform int uStart; uniform int uEnd;
uniform sampler2D uPrevSum; uniform int uHasPrev;
layout(location = 0) out vec4 oColor;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  oColor = uHasPrev != 0 ? texelFetch(uPrevSum, px, 0) : vec4(0.0);
  RsSurface s;
  if (!rsLoad(px, s)) return;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 65536; i++) {
    int k = uStart + i;
    if (k >= uEnd) break;
    RsLight L = rsLight(uLights, k);
    vec3 d, g;
    rsLightTerms(s, L, d, g);
    if (rsLum(d + g) > 0.0 && sceneVisible(s.pos, s.n, L.pos)) sum += d + g;
  }
  oColor = vec4(oColor.rgb + sum, 0.0);
}`;

/** Float MRT pass target used by the ReSTIR chains. */
export function createReSTIRTarget(width, height, count = 1, type = THREE.FloatType, filter = THREE.NearestFilter) {
  return new THREE.WebGLRenderTarget(width, height, {
    count, type, format: THREE.RGBAFormat, minFilter: filter, magFilter: filter, depthBuffer: false, generateMipmaps: false,
  });
}

/**
 * Builds the uniform set shared by every pass of a chain (G-buffer, lights, camera, frame/seed, neighbor
 * selection parameters). Values are refreshed by `updateReSTIRCommonUniforms`.
 */
export function createReSTIRCommonUniforms() {
  return {
    uSize: { value: new THREE.Vector2(1, 1) },
    uFrame: { value: 0 },
    uSeed: { value: 0 },
    uPos: { value: null }, uNrm: { value: null }, uAlb: { value: null },
    uPrevPos: { value: null }, uPrevNrm: { value: null }, uPrevAlb: { value: null },
    uLights: { value: null }, uPrevLights: { value: null },
    uLightCount: { value: 0 }, uPrevLightCount: { value: 0 },
    uCamPos: { value: new THREE.Vector3() }, uPrevCamPos: { value: new THREE.Vector3() },
    uPrevViewProj: { value: new THREE.Matrix4() },
    uNeighborMode: { value: 0 }, uNeighbors: { value: 3 }, uRadius: { value: 30 }, uCandidates: { value: 32 },
    uOmega: { value: 0.05 }, uBeta: { value: 8 }, uEarlyStop: { value: 1 }, uGeometryRejection: { value: 0 },
  };
}

/** Points the shared uniforms at the current/previous G-buffer, lights and camera state. */
export function updateReSTIRCommonUniforms(u, gbuffer, lights, frame, seed) {
  u.uSize.value.set(gbuffer.width, gbuffer.height);
  u.uFrame.value = frame >>> 0;
  u.uSeed.value = seed >>> 0;
  const c = gbuffer.current.textures, p = gbuffer.previous.textures;
  u.uPos.value = c[0]; u.uNrm.value = c[1]; u.uAlb.value = c[2];
  u.uPrevPos.value = p[0]; u.uPrevNrm.value = p[1]; u.uPrevAlb.value = p[2];
  u.uLights.value = lights.texture; u.uPrevLights.value = lights.prevTexture;
  u.uLightCount.value = lights.lightCount; u.uPrevLightCount.value = lights.prevLightCount;
  u.uCamPos.value.copy(gbuffer.cameraPosition);
  u.uPrevCamPos.value.copy(gbuffer.prevCameraPosition);
  u.uPrevViewProj.value.copy(gbuffer.prevViewProjection);
}

/** Fragment-pass `ShaderMaterial` with the ReSTIR common GLSL + scene BVH helpers prepended. */
export function createReSTIRPassMaterial(body, uniforms, extraGlsl = "") {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms,
    vertexShader: FSQ_VERT,
    fragmentShader: HEADER(extraGlsl) + body,
    depthTest: false,
    depthWrite: false,
  });
}

/**
 * ReSTIR direct lighting from many point lights (Bitterli et al. 2020) with optional compatibility-guided
 * neighbor selection (Junkins et al. 2026) and spatio-temporal control variates (Shi et al. 2026).
 *
 * ```js
 * const tracer = new GpuSceneBVH().build(staticRoot);
 * const lights = new ManyLightBuffer(2048);          // or flashLights.attachManyLights(lights)
 * const restir = new ReSTIRDirectLighting(renderer, { tracer, lights, width: 640, height: 360 });
 * restir.render(scene, camera);                       // -> restir.texture (linear HDR radiance)
 * composer.insertPass(restir.createCompositePass(), composer.passes.length - 1);
 * ```
 * Presets: `{ temporal: false, spatialPasses: 0 }` is plain RIS; `neighborSelection: "compatibility"` enables
 * R2; `controlVariates: true` enables ReSTCV.
 */
export class ReSTIRDirectLighting {
  constructor(renderer, {
    tracer,
    lights = null,
    gbuffer = null,
    width = 320,
    height = 180,
    initialCandidates = 32,
    temporal = true,
    reprojection = true,
    maxConfidence = 20,
    spatialPasses = 1,
    spatialNeighbors = 3,
    spatialRadius = 30,
    neighborSelection = "random",
    compatibilityCandidates = 32,
    compatibilityOmega = 0.05,
    compatibilityBeta = 8,
    earlyStop = true,
    geometryRejection = true,
    controlVariates = false,
    outputType = THREE.HalfFloatType,
    rng = Math.random,
  } = {}) {
    if (!tracer) throw new Error("ReSTIRDirectLighting: a built GpuSceneBVH `tracer` is required");
    this.renderer = renderer;
    this.tracer = tracer;
    this.ownsLights = !lights;
    this.lights = lights ?? new ManyLightBuffer(1024);
    this.ownsGBuffer = !gbuffer;
    this.gbuffer = gbuffer ?? new ReSTIRGBuffer(width, height);
    this.initialCandidates = initialCandidates;
    this.temporal = temporal;
    this.reprojection = reprojection;
    this.maxConfidence = maxConfidence;
    this.spatialPasses = spatialPasses;
    this.spatialNeighbors = spatialNeighbors;
    this.spatialRadius = spatialRadius;
    this.neighborSelection = neighborSelection;
    this.compatibilityCandidates = compatibilityCandidates;
    this.compatibilityOmega = compatibilityOmega;
    this.compatibilityBeta = compatibilityBeta;
    this.earlyStop = earlyStop;
    this.geometryRejection = geometryRejection;
    this.controlVariates = controlVariates;
    this.outputType = outputType;
    this.rng = rng;
    this.frame = 0;
    this.referenceLightsDone = 0;

    const u = (this.common = createReSTIRCommonUniforms());
    const T = tracer.uniforms;
    // Flags are int uniforms: SwiftShader/ANGLE miscompiles early returns guarded next to bool uniforms.
    const io = () => ({ uInRes: { value: null }, uInF: { value: null }, uCV: { value: 0 } });
    this.initialMaterial = createReSTIRPassMaterial(DI_INITIAL, {
      ...u, ...T, uInitialCandidates: { value: initialCandidates }, uCV: { value: 0 },
    });
    this.temporalMaterial = createReSTIRPassMaterial(DI_TEMPORAL, {
      ...u, ...T, ...io(), uHistRes: { value: null }, uHistF: { value: null }, uMaxConfidence: { value: maxConfidence }, uReproject: { value: 1 },
    });
    this.spatialMaterial = createReSTIRPassMaterial(DI_SPATIAL, { ...u, ...T, ...io(), uPassSalt: { value: 0 } });
    this.shadeMaterial = createReSTIRPassMaterial(DI_SHADE, { ...u, ...T, ...io() });
    this.referenceMaterial = createReSTIRPassMaterial(DI_REFERENCE, {
      ...u, ...T, uStart: { value: 0 }, uEnd: { value: 0 }, uPrevSum: { value: null }, uHasPrev: { value: 0 },
    });
    this.quad = new FullScreenQuad(this.initialMaterial);
    this._allocate();
  }

  _allocate() {
    const { width, height } = this.gbuffer;
    this.width = width;
    this.height = height;
    this._targets?.forEach((t) => t.dispose());
    this.output?.dispose();
    this._references?.forEach((t) => t.dispose());
    this._targets = [0, 1, 2, 3].map(() => createReSTIRTarget(width, height, 2));
    this.history = null;
    this.output = createReSTIRTarget(width, height, 1, this.outputType, this.outputType === THREE.FloatType ? THREE.NearestFilter : THREE.LinearFilter);
    this._references = [createReSTIRTarget(width, height, 1), createReSTIRTarget(width, height, 1)];
    this.reference = this._references[0];
    this.texture = this.output.texture;
    this.referenceLightsDone = 0;
  }

  /** Resizes the lighting resolution (and the owned G-buffer). History is discarded. */
  setSize(width, height) {
    if (this.ownsGBuffer) this.gbuffer.setSize(width, height);
    if (this.gbuffer.width !== this.width || this.gbuffer.height !== this.height) this._allocate();
  }

  /** Clears temporal history (e.g. after a camera cut). */
  resetHistory() {
    this.history = null;
  }

  _draw(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.quad.render(this.renderer);
  }

  /**
   * Runs G-buffer (when owned) → initial RIS → temporal → spatial → shading. Commits the light buffer, so call
   * once per frame after updating lights. Returns the HDR direct-lighting texture.
   */
  render(scene, camera) {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    if (this.ownsGBuffer) this.gbuffer.render(r, scene, camera);
    if (this.gbuffer.width !== this.width || this.gbuffer.height !== this.height) this._allocate();
    this.lights.commit();
    const u = this.common;
    updateReSTIRCommonUniforms(u, this.gbuffer, this.lights, this.frame, (this.rng() * 4294967296) >>> 0);
    u.uNeighborMode.value = this.neighborSelection === "compatibility" ? 1 : 0;
    u.uNeighbors.value = Math.min(this.spatialNeighbors, MAX_SPATIAL_NEIGHBORS);
    u.uRadius.value = this.spatialRadius;
    u.uCandidates.value = this.compatibilityCandidates;
    u.uOmega.value = this.compatibilityOmega;
    u.uBeta.value = this.compatibilityBeta;
    u.uEarlyStop.value = this.earlyStop ? 1 : 0;
    u.uGeometryRejection.value = this.geometryRejection ? 1 : 0;
    const cv = this.controlVariates ? 1 : 0;

    // Four reservoir targets: the history plus three free ones for initial → temporal → spatial ping-pong.
    let a = null, b = null, c = null;
    for (const t of this._targets) {
      if (t === this.history) continue;
      if (!a) a = t;
      else if (!b) b = t;
      else if (!c) c = t;
    }
    const im = this.initialMaterial.uniforms;
    im.uInitialCandidates.value = this.initialCandidates;
    im.uCV.value = cv;
    this._draw(this.initialMaterial, a);
    let cur = a;
    if (this.temporal && this.history && this.gbuffer.frame > 1) {
      const tm = this.temporalMaterial.uniforms;
      tm.uInRes.value = cur.textures[0]; tm.uInF.value = cur.textures[1];
      tm.uHistRes.value = this.history.textures[0]; tm.uHistF.value = this.history.textures[1];
      tm.uMaxConfidence.value = this.maxConfidence;
      tm.uReproject.value = this.reprojection ? 1 : 0;
      tm.uCV.value = cv;
      this._draw(this.temporalMaterial, b);
      cur = b;
    }
    const sm = this.spatialMaterial.uniforms;
    for (let k = 0; k < this.spatialPasses; k++) {
      sm.uInRes.value = cur.textures[0]; sm.uInF.value = cur.textures[1];
      sm.uCV.value = cv;
      sm.uPassSalt.value = k * 0x9e37 + 1;
      const dst = cur === b ? c : b;
      this._draw(this.spatialMaterial, dst);
      cur = dst;
    }
    const sh = this.shadeMaterial.uniforms;
    sh.uInRes.value = cur.textures[0]; sh.uInF.value = cur.textures[1]; sh.uCV.value = cv;
    this._draw(this.shadeMaterial, this.output);
    this.history = this.temporal ? cur : null;
    r.setRenderTarget(prevTarget);
    this.frame++;
    return this.texture;
  }

  /** Restarts the exact reference (call after the camera, scene or lights changed). */
  resetReference() {
    this.referenceLightsDone = 0;
  }

  /**
   * Exact reference of the same direct lighting: loops over every light with a shadow ray each, for the
   * G-buffer/lights of the last `render()`. Call repeatedly with `lightsPerCall` to spread the work over
   * frames; returns true once all lights are summed into `reference.texture` (float, linear HDR). Restart
   * with `resetReference()`.
   */
  accumulateReference(lightsPerCall = Infinity) {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const total = this.lights.lightCount;
    const rm = this.referenceMaterial.uniforms;
    const start = this.referenceLightsDone;
    const end = Math.min(total, start + lightsPerCall);
    if (end > start || start === 0) {
      const dst = this.reference === this._references[0] ? this._references[1] : this._references[0];
      rm.uStart.value = start;
      rm.uEnd.value = end;
      rm.uPrevSum.value = this.reference.texture;
      rm.uHasPrev.value = start > 0 ? 1 : 0;
      this._draw(this.referenceMaterial, dst);
      this.reference = dst;
    }
    this.referenceLightsDone = end;
    r.setRenderTarget(prevTarget);
    return end >= total;
  }

  /** EffectComposer pass adding this lighting (and optional `ReSTIRGI` indirect) onto the beauty buffer. */
  createCompositePass(options = {}) {
    return new ReSTIRCompositePass(this, options);
  }

  dispose() {
    this._targets.forEach((t) => t.dispose());
    this.output.dispose();
    this._references.forEach((t) => t.dispose());
    if (this.ownsGBuffer) this.gbuffer.dispose();
    if (this.ownsLights) this.lights.dispose();
    for (const m of [this.initialMaterial, this.temporalMaterial, this.spatialMaterial, this.shadeMaterial, this.referenceMaterial]) m.dispose();
    this.quad.dispose();
  }
}

/**
 * Post-processing pass: `out = beauty + directIntensity * direct + indirectIntensity * indirect`. `view`
 * selects `"composite"`, `"direct"` (lighting only) or `"reference"` (direct reference only). Insert before
 * the tone-mapping `OutputPass` so the addition happens in linear HDR.
 */
export class ReSTIRCompositePass extends Pass {
  constructor(direct, { indirect = null, directIntensity = 1, indirectIntensity = 1, view = "composite" } = {}) {
    super();
    this.direct = direct;
    this.indirect = indirect;
    this.view = view;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tDirect: { value: null },
        tIndirect: { value: null },
        uDirect: { value: directIntensity },
        uIndirect: { value: indirectIntensity },
        uView: { value: 0 },
      },
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse; uniform sampler2D tDirect; uniform sampler2D tIndirect;
        uniform float uDirect; uniform float uIndirect; uniform int uView;
        varying vec2 vUv;
        void main() {
          vec4 beauty = texture2D(tDiffuse, vUv);
          vec3 d = texture2D(tDirect, vUv).rgb * uDirect;
          vec3 ind = texture2D(tIndirect, vUv).rgb * uIndirect;
          vec3 c = uView == 0 ? beauty.rgb + d + ind : d + ind;
          gl_FragColor = vec4(c, beauty.a);
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.fsQuad = new FullScreenQuad(this.material);
    this._black = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
    this._black.needsUpdate = true;
  }

  get directIntensity() { return this.material.uniforms.uDirect.value; }
  set directIntensity(v) { this.material.uniforms.uDirect.value = v; }
  get indirectIntensity() { return this.material.uniforms.uIndirect.value; }
  set indirectIntensity(v) { this.material.uniforms.uIndirect.value = v; }

  render(renderer, writeBuffer, readBuffer) {
    const u = this.material.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    const ref = this.view === "reference";
    u.tDirect.value = ref ? this.direct.reference.texture : this.direct.texture;
    u.tIndirect.value = this.indirect && !ref ? this.indirect.texture : this._black;
    u.uView.value = this.view === "composite" ? 0 : 1;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.fsQuad.render(renderer);
  }

  dispose() {
    this.material.dispose();
    this.fsQuad.dispose();
    this._black.dispose();
  }
}

export { MAX_SPATIAL_NEIGHBORS as RESTIR_MAX_SPATIAL_NEIGHBORS };
