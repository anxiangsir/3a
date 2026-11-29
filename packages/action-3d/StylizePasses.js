// Stylization post passes for three's EffectComposer / `PostProcessStack.insertPass` (all opt-in):
//   NormalDepthPass  view-space normal + linear view depth pre-pass, shared by TiltShiftPass and InkOutlinePass
//   NanGuardPass     replaces NaN / Inf texels with the mean of their finite neighbours (insert before bloom)
//   TiltShiftPass    depth-band (or screen-band) bokeh gather, optional Bayer-8 level quantization and
//                    low-resolution rendering with a sharp-bilinear upsample
//   InkOutlinePass   ink lines from the perspective-correct second difference of 1/z plus normal folds, with
//                    world-anchored stroke wobble / pressure and luminance-threshold cross-hatching with log2 LOD
//   KuwaharaPass     anisotropic Kuwahara filter (structure tensor + 8 polynomially weighted sectors)
//   PixelArtPass     block downsample, ordered 4x4 Bayer dither, nearest palette colour (OKLab), integer upscale
//
// Portions ported from kevintngo/cinderwatch src/20-post.js — MIT, Copyright (c) 2026 kevintngo
//   (TiltShiftPass: circle-of-confusion bands, near-field bleed probe, golden-angle gather, Bayer-8 quantization,
//   sharp-bilinear upsample)
// Portions ported from kevintngo/procedural-rpg src/gfx/glsl/pencil.js, src/gfx/passes/post.js — MIT,
//   Copyright (c) 2026 kevintngo (InkOutlinePass: normal fold term, odd-stroke fade across hatch LOD levels)
// Portions ported from yaoderek/littlecity.io src/render/shaders/composite.ts, src/render/shaders/surface.ts — MIT,
//   Copyright (c) 2026 Derek Yao and contributors (InkOutlinePass: 1/z second-difference depth edge, world-anchored
//   hatch layers whose spacing stays constant on screen through log2 LOD)
// Portions ported from coding-nanami/davinci-mechanics index.html — MIT, Copyright (c) 2026 Coding Nanami
//   (InkOutlinePass: two hatch directions gated by lightness thresholds)
// Technique inspired by Leonxlnx/beautiful-wonderland (idea only; independent implementation) — KuwaharaPass follows
//   Kyprianidis, Kang & Döllner 2009 "Image and Video Abstraction by Anisotropic Kuwahara Filtering" and the
//   polynomial sector weights of Kyprianidis et al. 2010.
// Technique inspired by cola5939/pixel-dioramas (idea only; independent implementation) — PixelArtPass
// Technique inspired by loktar00/sled-free-exact (idea only; independent implementation) — PixelArtPass
// Technique inspired by emollick/ai-portals (idea only; independent implementation) — NanGuardPass
import * as THREE from "three";
import { Pass, FullScreenQuad } from "three/addons/postprocessing/Pass.js";

const FS_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

function fsMaterial(fragmentShader, uniforms, defines = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: FS_VERTEX,
    fragmentShader,
    uniforms,
    defines,
    depthTest: false,
    depthWrite: false,
  });
}

function makeTarget(type, filter) {
  return new THREE.WebGLRenderTarget(1, 1, {
    type,
    format: THREE.RGBAFormat,
    minFilter: filter,
    magFilter: filter,
    depthBuffer: false,
    generateMipmaps: false,
  });
}

function fitTarget(target, w, h) {
  if (target.width !== w || target.height !== h) target.setSize(w, h);
}

/** Standard composer output: screen when last, otherwise `writeBuffer`. */
function present(pass, renderer, writeBuffer) {
  renderer.setRenderTarget(pass.renderToScreen ? null : writeBuffer);
  if (pass.clear) renderer.clear();
  pass.fsQuad.render(renderer);
}

const texWidth = (t) => Math.max(1, t.image?.width | 0);
const texHeight = (t) => Math.max(1, t.image?.height | 0);

/**
 * Defines accessors on `Class.prototype` that read and write `this[materialKey].uniforms[name].value` directly, so
 * `render()` copies no parameters per frame (no boxed doubles, no allocation) and range clamps live in the shaders.
 */
function exposeUniforms(Class, materialKey, map) {
  for (const prop of Object.keys(map)) {
    const name = map[prop];
    Object.defineProperty(Class.prototype, prop, {
      configurable: true,
      enumerable: true,
      get() { return this[materialKey].uniforms[name].value; },
      set(v) { this[materialKey].uniforms[name].value = v; },
    });
  }
}

// PCG3D hash (Jarzynski & Olano 2020) and trilinear value noise, used for world-anchored stroke variation.
const GLSL_NOISE = /* glsl */ `
uvec3 pcg3(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
float latticeHash(ivec3 c) { return float(pcg3(uvec3(c + 1073741824)).x) * (1.0 / 4294967296.0); }
float valueNoise3(vec3 p) {
  vec3 i = floor(p), f = p - i, u = f * f * (3.0 - 2.0 * f);
  ivec3 c = ivec3(i);
  float x00 = mix(latticeHash(c), latticeHash(c + ivec3(1, 0, 0)), u.x);
  float x10 = mix(latticeHash(c + ivec3(0, 1, 0)), latticeHash(c + ivec3(1, 1, 0)), u.x);
  float x01 = mix(latticeHash(c + ivec3(0, 0, 1)), latticeHash(c + ivec3(1, 0, 1)), u.x);
  float x11 = mix(latticeHash(c + ivec3(0, 1, 1)), latticeHash(c + ivec3(1, 1, 1)), u.x);
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}`;

// Recursive Bayer thresholds in [0, 1) (ported from cinderwatch).
const GLSL_BAYER = /* glsl */ `
float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
float bayer8(vec2 a) { return bayer4(0.5 * a) * 0.25 + bayer2(a); }`;

// ------------------------------------------------------------------------------------------- normal + depth pre-pass

const NORMAL_DEPTH_VERTEX = /* glsl */ `
#include <common>
#include <batching_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
varying vec3 vNdViewPos;
varying vec3 vNdViewNormal;
void main() {
  #include <batching_vertex>
  #include <beginnormal_vertex>
  #include <morphinstance_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  #include <logdepthbuf_vertex>
  #include <clipping_planes_vertex>
  vNdViewPos = mvPosition.xyz;
  vNdViewNormal = transformedNormal;
}`;

const NORMAL_DEPTH_FRAGMENT = /* glsl */ `
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
varying vec3 vNdViewPos;
varying vec3 vNdViewNormal;
void main() {
  #include <clipping_planes_fragment>
  #include <logdepthbuf_fragment>
#ifdef FACE_NORMALS
  vec3 n = normalize(cross(dFdx(vNdViewPos), dFdy(vNdViewPos)));
#else
  vec3 n = normalize(vNdViewNormal) * (gl_FrontFacing ? 1.0 : -1.0);
#endif
  gl_FragColor = vec4(n, -vNdViewPos.z);
}`;

/**
 * Renders the scene once with an override material into a float target holding the view-space unit normal (`rgb`)
 * and the positive linear view depth (`a`; `0` where nothing was drawn). Meshes only (incl. instanced, batched,
 * skinned and morphed); sprites and points are drawn as plain geometry.
 * Insert it ahead of the passes that read it (`stack.insertPass(prepass, { after: "scene" })`) and hand the same
 * instance to `TiltShiftPass` / `InkOutlinePass` as `prepass`; it does not touch the composer's colour buffers.
 */
export class NormalDepthPass extends Pass {
  /**
   * @param {THREE.Scene} scene
   * @param {THREE.Camera} camera
   * @param {{ faceNormals?: boolean, type?: THREE.TextureDataType }} [options]
   *   `faceNormals` derives flat normals from screen derivatives (crisp folds on smooth-shaded meshes);
   *   `type` defaults to `FloatType` (1/z edges need the precision).
   */
  constructor(scene, camera, { faceNormals = false, type = THREE.FloatType } = {}) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = false;
    this.material = new THREE.ShaderMaterial({
      vertexShader: NORMAL_DEPTH_VERTEX,
      fragmentShader: NORMAL_DEPTH_FRAGMENT,
      side: THREE.DoubleSide,
      clipping: true,
      defines: faceNormals ? { FACE_NORMALS: 1 } : {},
    });
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      type,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      generateMipmaps: false,
    });
    this._clearColor = new THREE.Color();
  }

  /** `rgb` = view-space normal, `a` = linear view depth (0 = background). */
  get texture() {
    return this.target.texture;
  }

  setCamera(camera) {
    this.camera = camera;
  }

  setSize(width, height) {
    fitTarget(this.target, Math.max(1, width | 0), Math.max(1, height | 0));
  }

  /** Renders the pre-pass; the composer arguments are ignored so it can also be called directly. */
  render(renderer) {
    const scene = this.scene;
    const shadowMap = renderer.shadowMap;
    const prevTarget = renderer.getRenderTarget();
    const prevOverride = scene.overrideMaterial;
    const prevBackground = scene.background;
    const prevAutoClear = renderer.autoClear;
    const prevAlpha = renderer.getClearAlpha();
    const prevShadowAuto = shadowMap.autoUpdate;
    const prevShadowNeeds = shadowMap.needsUpdate;
    renderer.getClearColor(this._clearColor);

    scene.overrideMaterial = this.material;
    scene.background = null;
    shadowMap.autoUpdate = false;
    shadowMap.needsUpdate = false;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(scene, this.camera);

    renderer.setClearColor(this._clearColor, prevAlpha);
    renderer.autoClear = prevAutoClear;
    shadowMap.autoUpdate = prevShadowAuto;
    shadowMap.needsUpdate = prevShadowNeeds;
    scene.background = prevBackground;
    scene.overrideMaterial = prevOverride;
    renderer.setRenderTarget(prevTarget);
  }

  dispose() {
    this.material.dispose();
    this.target.dispose();
  }
}

// --------------------------------------------------------------------------------------------------------- NaN guard

const NAN_GUARD_FS = /* glsl */ `
uniform sampler2D tDiffuse;
varying vec2 vUv;
// Exponent bits all set <=> NaN or +-Inf; immune to fast-math folding of isnan()/isinf().
bool nonFinite(vec4 c) {
  return any(equal(floatBitsToUint(c) & uvec4(0x7f800000u), uvec4(0x7f800000u)));
}
void main() {
  ivec2 size = textureSize(tDiffuse, 0);
  ivec2 p = ivec2(vUv * vec2(size));
  vec4 c = texelFetch(tDiffuse, p, 0);
  if (!nonFinite(c)) { gl_FragColor = c; return; }
  vec4 sum = vec4(0.0);
  float n = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      ivec2 q = p + ivec2(i, j);
      if ((i == 0 && j == 0) || any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
      vec4 s = texelFetch(tDiffuse, q, 0);
      if (!nonFinite(s)) { sum += s; n += 1.0; }
    }
  }
  gl_FragColor = n > 0.0 ? sum / n : vec4(0.0, 0.0, 0.0, 1.0);
}`;

/**
 * Replaces every texel with a NaN or infinite channel by the mean of its finite 8-neighbours (black when none are).
 * Insert before bloom (`stack.insertPass(new NanGuardPass(), { before: "bloom" })`): the bloom mip chain otherwise
 * spreads one bad texel into a black or white blotch.
 */
export class NanGuardPass extends Pass {
  constructor() {
    super();
    this.material = fsMaterial(NAN_GUARD_FS, { tDiffuse: { value: null } });
    this.fsQuad = new FullScreenQuad(this.material);
  }

  render(renderer, writeBuffer, readBuffer) {
    this.material.uniforms.tDiffuse.value = readBuffer.texture;
    present(this, renderer, writeBuffer);
  }

  dispose() {
    this.material.dispose();
    this.fsQuad.dispose();
  }
}

// -------------------------------------------------------------------------------------------------------- tilt-shift

const TILT_GATHER_FS = /* glsl */ `
#define MAX_TAPS 64
uniform sampler2D tDiffuse;
#ifdef TILT_DEPTH
uniform sampler2D tDepth;
#endif
uniform vec2 uGatherSize;
uniform float uFocus;
uniform float uFocusRange;
uniform float uBlurRange;
uniform float uNearFocusRange;
uniform float uNearBlurRange;
uniform float uNearScale;
uniform float uNearThreshold;
uniform float uMaxRadius;
uniform float uLevels;
uniform vec2 uDither;
varying vec2 vUv;
${GLSL_BAYER}
float gMaxR;
// Signed distance from the focal plane: + is farther (depth mode) / higher on screen (screen mode).
float focalOffset(vec2 uv) {
#ifdef TILT_DEPTH
  float z = texture2D(tDepth, uv).a;
  return (z > 0.0 ? z : 1e6) - uFocus;
#else
  return uv.y - uFocus;
#endif
}
float cocAt(float s) {
  return s > 0.0
    ? clamp((s - uFocusRange) / max(uBlurRange, 1e-6), 0.0, 1.0) * gMaxR
    : clamp((-s - uNearFocusRange) / max(uNearBlurRange, 1e-6), 0.0, 1.0) * gMaxR * uNearScale;
}
void main() {
  gMaxR = max(uMaxRadius, 0.75);
  vec2 texel = 1.0 / uGatherSize;
  float dc = focalOffset(vUv), cc = cocAt(dc);
  vec4 src = texture2D(tDiffuse, vUv);
  vec3 col = src.rgb;
  bool gather = cc >= uNearThreshold;
#ifdef TILT_DEPTH
  if (!gather) {
    // In-focus texel: still blur when a defocused foreground neighbour bleeds over it.
    float near = 0.0;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.7853982;
      vec2 o = vec2(cos(a), sin(a)) * texel * gMaxR * (mod(float(i), 2.0) < 0.5 ? 0.95 : 0.5);
      float sd = focalOffset(vUv + o);
      if (sd < dc) near = max(near, cocAt(sd));
    }
    gather = near >= 0.5;
  }
#endif
  if (gather) {
    float tot = 1.0, rad = 0.75, ang = bayer4(gl_FragCoord.xy + uDither) * 6.2831853;
    for (int i = 0; i < MAX_TAPS; i++) {
      ang += 2.39996323;
      vec2 tc = vUv + vec2(cos(ang), sin(ang)) * texel * rad;
      float sd = focalOffset(tc), sc = cocAt(sd);
#ifdef TILT_DEPTH
      if (sd > dc) sc = clamp(sc, 0.0, cc * 2.0);
#endif
      float m = smoothstep(rad - 0.5, rad + 0.5, sc);
      col += mix(col / tot, texture2D(tDiffuse, tc).rgb, m);
      tot += 1.0;
      rad += 1.35 / rad;
      if (rad > gMaxR) break;
    }
    col /= tot;
  }
  if (uLevels > 0.0) col = floor(col * uLevels + bayer8(gl_FragCoord.xy + uDither)) / uLevels;
  gl_FragColor = vec4(col, src.a);
}`;

const SHARP_UPSAMPLE_FS = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 uTex;
uniform vec2 uOut;
uniform vec2 uSub;
varying vec2 vUv;
void main() {
  vec2 texel = vUv * uTex + uSub, scale = max(uOut / uTex, vec2(1.0));
  vec2 tf = floor(texel), f = texel - tf, region = 0.5 - 0.5 / scale, cen = f - 0.5;
  vec2 off = (cen - clamp(cen, -region, region)) * scale + 0.5;
  gl_FragColor = texture2D(tDiffuse, (tf + off) / uTex);
}`;

/**
 * Miniature-style defocus. Depth mode (pass `prepass`, or `scene` + `camera` for a private pre-pass) blurs by the
 * linear view depth's distance from `focus`; screen mode (neither) blurs by the screen row's distance from `focus`
 * (0 = bottom, 1 = top). Beyond the in-focus band (`focusRange` / `nearFocusRange`) the circle of confusion ramps to
 * `maxRadius` px (≤ ~13: 64 taps) over `blurRange` / `nearBlurRange` (near side scaled by `nearScale`); in depth mode
 * an in-focus texel (CoC < `nearThreshold`) still gathers when a blurred foreground neighbour overlaps it.
 * `levels > 0` quantizes each channel to that many steps with Bayer-8 ordered dither (display-referred: insert
 * `{ after: "output" }`). `pixelScale > 1` gathers at 1/pixelScale resolution and upsamples with sharp-bilinear
 * filtering (crisp pixel edges; `subpixel` shifts the sample grid, e.g. by a snapped camera's residual offset).
 * Every parameter is a live accessor onto the shader uniforms.
 */
export class TiltShiftPass extends Pass {
  /**
   * @param {{
   *   scene?: THREE.Scene, camera?: THREE.Camera, prepass?: NormalDepthPass,
   *   focus?: number, focusRange?: number, blurRange?: number,
   *   nearFocusRange?: number, nearBlurRange?: number, nearScale?: number, nearThreshold?: number,
   *   maxRadius?: number, levels?: number, pixelScale?: number,
   * }} [options] distances are world units in depth mode and screen heights in screen mode
   */
  constructor({
    scene = null,
    camera = null,
    prepass = null,
    focus,
    focusRange,
    blurRange,
    nearFocusRange,
    nearBlurRange,
    nearScale,
    nearThreshold = 0.25,
    maxRadius = 9,
    levels = 0,
    pixelScale = 1,
  } = {}) {
    super();
    this._ownsPrepass = !prepass && !!scene && !!camera;
    /** @type {NormalDepthPass | null} */
    this.prepass = prepass || (this._ownsPrepass ? new NormalDepthPass(scene, camera) : null);
    const depth = !!this.prepass;
    /** `"depth"` or `"screen"`, fixed at construction. */
    this.mode = depth ? "depth" : "screen";
    this.gatherMaterial = fsMaterial(TILT_GATHER_FS, {
      tDiffuse: { value: null },
      tDepth: { value: null },
      uGatherSize: { value: new THREE.Vector2(1, 1) },
      uFocus: { value: 0 },
      uFocusRange: { value: 0 },
      uBlurRange: { value: 1 },
      uNearFocusRange: { value: 0 },
      uNearBlurRange: { value: 1 },
      uNearScale: { value: 1 },
      uNearThreshold: { value: 0.25 },
      uMaxRadius: { value: 9 },
      uLevels: { value: 0 },
      uDither: { value: new THREE.Vector2() },
    }, depth ? { TILT_DEPTH: 1 } : {});
    this.upsampleMaterial = fsMaterial(SHARP_UPSAMPLE_FS, {
      tDiffuse: { value: null },
      uTex: { value: new THREE.Vector2(1, 1) },
      uOut: { value: new THREE.Vector2(1, 1) },
      uSub: { value: new THREE.Vector2() },
    });
    this.focus = focus ?? (depth ? 10 : 0.5);
    this.focusRange = focusRange ?? (depth ? 1 : 0.06);
    this.blurRange = blurRange ?? (depth ? 10 : 0.3);
    this.nearFocusRange = nearFocusRange ?? (depth ? 1 : this.focusRange);
    this.nearBlurRange = nearBlurRange ?? (depth ? 4 : this.blurRange);
    this.nearScale = nearScale ?? (depth ? 0.5 : 1);
    this.nearThreshold = nearThreshold;
    this.maxRadius = maxRadius;
    this.levels = levels;
    /** Integer downscale of the gather (1 = full resolution). */
    this.pixelScale = pixelScale;
    /** Integer dither-pattern offset (e.g. the camera's snapped texel position) so the pattern sticks to the world. */
    this.ditherOffset = this.gatherMaterial.uniforms.uDither.value;
    /** Sub-texel offset of the sharp-bilinear upsample (`pixelScale > 1`). */
    this.subpixel = this.upsampleMaterial.uniforms.uSub.value;
    this.fsQuad = new FullScreenQuad(this.gatherMaterial);
    this._low = makeTarget(THREE.HalfFloatType, THREE.LinearFilter);
    this._lowKey = new Int32Array(3); // w, h, pixelScale the low-res target was sized for
  }

  setCamera(camera) {
    if (this._ownsPrepass) this.prepass.setCamera(camera);
  }

  setSize(width, height) {
    if (this._ownsPrepass) this.prepass.setSize(width, height);
  }

  render(renderer, writeBuffer, readBuffer) {
    const w = texWidth(readBuffer.texture), h = texHeight(readBuffer.texture);
    if (this._ownsPrepass) {
      this.prepass.setSize(w, h);
      this.prepass.render(renderer);
    }
    const u = this.gatherMaterial.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.tDepth.value = this.prepass ? this.prepass.texture : null;
    this.fsQuad.material = this.gatherMaterial;
    const ps = Math.max(1, this.pixelScale | 0);
    if (ps === 1) {
      u.uGatherSize.value.set(w, h);
      present(this, renderer, writeBuffer);
      return;
    }
    const low = this._low, key = this._lowKey;
    if (key[0] !== w || key[1] !== h || key[2] !== ps) {
      fitTarget(low, Math.ceil(w / ps), Math.ceil(h / ps));
      key[0] = w;
      key[1] = h;
      key[2] = ps;
    }
    u.uGatherSize.value.set(low.width, low.height);
    renderer.setRenderTarget(low);
    this.fsQuad.render(renderer);

    const up = this.upsampleMaterial.uniforms;
    up.tDiffuse.value = low.texture;
    up.uTex.value.set(low.width, low.height);
    up.uOut.value.set(w, h);
    this.fsQuad.material = this.upsampleMaterial;
    present(this, renderer, writeBuffer);
  }

  dispose() {
    this.gatherMaterial.dispose();
    this.upsampleMaterial.dispose();
    this._low.dispose();
    this.fsQuad.dispose();
    if (this._ownsPrepass) this.prepass.dispose();
  }
}
exposeUniforms(TiltShiftPass, "gatherMaterial", {
  focus: "uFocus",
  focusRange: "uFocusRange",
  blurRange: "uBlurRange",
  nearFocusRange: "uNearFocusRange",
  nearBlurRange: "uNearBlurRange",
  nearScale: "uNearScale",
  nearThreshold: "uNearThreshold",
  maxRadius: "uMaxRadius",
  levels: "uLevels",
});

// ------------------------------------------------------------------------------------------------------ ink outline

const INK_FS = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tNormalDepth;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform mat4 uProj;
uniform vec3 uInk;
uniform float uOpacity;
uniform float uThickness;
uniform float uDepthThreshold;
uniform float uFoldLow;
uniform float uFoldHigh;
uniform float uWobble;
uniform float uWobbleScale;
uniform float uPressure;
uniform float uHatch;
uniform float uHatchLight;
uniform float uHatchDark;
uniform float uHatchSpacing;
uniform float uHatchWidth;
varying vec2 vUv;
${GLSL_NOISE}

ivec2 gSize;
bool gPersp;     // perspective projections have -1 in row 3 of column 2
vec4 gbuf(ivec2 p) { return texelFetch(tNormalDepth, clamp(p, ivec2(0), gSize - 1), 0); }

vec3 viewPosAt(vec2 uv, float z) {
  vec2 ndc = uv * 2.0 - 1.0;
  if (gPersp) {
    vec4 r = uProjInv * vec4(ndc, 1.0, 1.0);
    vec3 d = r.xyz / r.w;
    return d * (z / -d.z);
  }
  vec4 r = uProjInv * vec4(ndc, 0.0, 1.0);
  return vec3(r.xy / r.w, -z);
}

// Second difference along one axis. In perspective 1/z is affine across any flat face, so its second difference is
// zero on planes at every viewing angle; times z^2 it is the depth jump in world units again. Background reads as
// 1/z = 0 (perspective) or a huge depth (orthographic).
float axisJump(vec4 m, vec4 a, vec4 b) {
  if (gPersp) {
    float ia = a.a > 0.0 ? 1.0 / a.a : 0.0;
    float ib = b.a > 0.0 ? 1.0 / b.a : 0.0;
    return abs(ia + ib - 2.0 / m.a) * m.a * m.a;
  }
  float za = a.a > 0.0 ? a.a : 1e6;
  float zb = b.a > 0.0 ? b.a : 1e6;
  return abs(za + zb - 2.0 * m.a);
}
float foldTo(vec3 n0, vec4 s) { return s.a > 0.0 ? 1.0 - dot(n0, s.xyz) : 0.0; }

// One hatch layer anchored on the surface (q in world units). Stroke spacing stays near uHatchSpacing px: every
// doubling of the pixel footprint drops to the next power-of-two world spacing, and the odd strokes that the
// coarser level lacks fade out on the way so nothing pops.
float hatchLayer(vec2 q, vec2 dir, float unit, float spacingPx, float fr, float seed) {
  float across = dot(q, vec2(-dir.y, dir.x)) / unit;
  float i = floor(across + 0.5);
  float dPx = abs(across - i) * spacingPx;
  float halfW = 0.5 * uHatchWidth;
  float stroke = 1.0 - smoothstep(halfW - 0.5, halfW + 0.5, dPx);
  float keep = 1.0 - mod(i, 2.0) * smoothstep(0.2, 0.95, fr);
  float lift = smoothstep(0.22, 0.6, valueNoise3(vec3(dot(q, dir) * 1.5, i * unit * 3.0, seed)));
  return stroke * keep * lift;
}

void main() {
  gSize = textureSize(tNormalDepth, 0);
  gPersp = uProj[2][3] < -0.5;
  ivec2 p0 = ivec2(vUv * vec2(gSize));
  vec4 color = texture2D(tDiffuse, vUv);
  vec4 g0 = gbuf(p0);
  ivec2 p = p0;
  vec3 wp = vec3(0.0), wn = vec3(0.0, 1.0, 0.0);
  float pressure = 1.0;
  if (g0.a > 0.0) {
    wp = (uCamWorld * vec4(viewPosAt(vUv, g0.a), 1.0)).xyz;
    wn = normalize(mat3(uCamWorld) * g0.xyz);
    vec3 q = wp * uWobbleScale;
    vec2 jitter = vec2(valueNoise3(q), valueNoise3(q + vec3(19.1, 7.3, 3.7))) - 0.5;
    p += ivec2(floor(jitter * 2.0 * uWobble + 0.5));
    pressure = mix(1.0 - uPressure, 1.0, valueNoise3(q * 0.5 + vec3(41.0)));
  }

  float line = 0.0;
  vec4 m = gbuf(p);
  if (m.a > 0.0) {
    int o = max(1, int(uThickness + 0.5));
    float jump = 0.0, fold = 0.0;
    if (p.x - o >= 0 && p.x + o < gSize.x) {
      vec4 a = gbuf(p + ivec2(o, 0)), b = gbuf(p - ivec2(o, 0));
      jump = axisJump(m, a, b);
      fold = max(foldTo(m.xyz, a), foldTo(m.xyz, b));
    }
    if (p.y - o >= 0 && p.y + o < gSize.y) {
      vec4 c = gbuf(p + ivec2(0, o)), d = gbuf(p - ivec2(0, o));
      jump = max(jump, axisJump(m, c, d));
      fold = max(fold, max(foldTo(m.xyz, c), foldTo(m.xyz, d)));
    }
    float depthT = max(uDepthThreshold, 1e-6);
    line = max(smoothstep(depthT, depthT * 2.0, jump), smoothstep(uFoldLow, max(uFoldHigh, uFoldLow + 1e-4), fold)) * pressure;
  }

  if (uHatch > 0.0 && g0.a > 0.0) {
    float lightness = pow(clamp(dot(color.rgb, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0), 1.0 / 2.2);
    float foot = (gPersp ? g0.a : 1.0) * 2.0 / (uProj[1][1] * float(gSize.y));
    vec3 an = abs(wn);
    vec2 q = (an.x > an.y && an.x > an.z) ? wp.zy : (an.y > an.z ? wp.xz : wp.xy);
    float lod = log2(max(foot * max(uHatchSpacing, 1.0), 1e-8));
    float lo = floor(lod), fr = lod - lo, unit = exp2(lo), spacingPx = unit / foot;
    float h1 = hatchLayer(q, vec2(0.70710678, 0.70710678), unit, spacingPx, fr, 1.0)
      * (1.0 - smoothstep(uHatchLight - 0.08, uHatchLight + 0.08, lightness));
    float h2 = hatchLayer(q, vec2(0.70710678, -0.70710678), unit, spacingPx, fr, 2.0)
      * (1.0 - smoothstep(uHatchDark - 0.08, uHatchDark + 0.08, lightness));
    color.rgb = mix(color.rgb, uInk, clamp(h1 + h2, 0.0, 1.0) * uHatch * pressure);
  }
  color.rgb = mix(color.rgb, uInk, clamp(line, 0.0, 1.0) * uOpacity);
  gl_FragColor = color;
}`;

/**
 * Ink outlines from a normal + depth pre-pass: silhouettes and steps where the perspective-correct second difference
 * of 1/z (times z², i.e. world units) exceeds `depthThreshold`, folds where neighbouring normals turn by more than
 * `foldLow..foldHigh` (in `1 - cos`), never on flat faces however grazing the view. Stroke position wobbles by up to
 * `wobble` px and ink pressure varies by `pressure`, both from noise anchored in world space (lines keep their
 * shape while the camera moves). `hatch > 0` adds two cross-hatch directions below the lightness thresholds
 * `hatchLight` / `hatchDark`, laid in world space on the surface's dominant plane at ~`hatchSpacing` px.
 * Pass `prepass` (shared) or `scene` + `camera` (private pre-pass). Every parameter is a live accessor onto the
 * shader uniforms; `color` is the uniform's own `THREE.Color` (linear when inserted before the output pass).
 */
export class InkOutlinePass extends Pass {
  /**
   * @param {{
   *   scene?: THREE.Scene, camera?: THREE.Camera, prepass?: NormalDepthPass, faceNormals?: boolean,
   *   color?: THREE.ColorRepresentation, opacity?: number, thickness?: number, depthThreshold?: number,
   *   foldLow?: number, foldHigh?: number, wobble?: number, wobbleScale?: number, pressure?: number,
   *   hatch?: number, hatchLight?: number, hatchDark?: number, hatchSpacing?: number, hatchWidth?: number,
   * }} [options]
   */
  constructor({
    scene = null,
    camera = null,
    prepass = null,
    faceNormals = false,
    color = 0x15120f,
    opacity = 1,
    thickness = 1,
    depthThreshold = 0.08,
    foldLow = 0.25,
    foldHigh = 0.6,
    wobble = 0.75,
    wobbleScale = 3,
    pressure = 0.35,
    hatch = 0,
    hatchLight = 0.55,
    hatchDark = 0.3,
    hatchSpacing = 6,
    hatchWidth = 1.2,
  } = {}) {
    super();
    if (!prepass && !(scene && camera)) throw new TypeError("InkOutlinePass needs `prepass` or `scene` + `camera`");
    this._ownsPrepass = !prepass;
    /** @type {NormalDepthPass} */
    this.prepass = prepass || new NormalDepthPass(scene, camera, { faceNormals });
    this.camera = camera || this.prepass.camera;
    this.material = fsMaterial(INK_FS, {
      tDiffuse: { value: null },
      tNormalDepth: { value: null },
      uProjInv: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
      uProj: { value: new THREE.Matrix4() },
      uInk: { value: new THREE.Color() },
      uOpacity: { value: 1 },
      uThickness: { value: 1 },
      uDepthThreshold: { value: 0.08 },
      uFoldLow: { value: 0.25 },
      uFoldHigh: { value: 0.6 },
      uWobble: { value: 0 },
      uWobbleScale: { value: 1 },
      uPressure: { value: 0 },
      uHatch: { value: 0 },
      uHatchLight: { value: 0.55 },
      uHatchDark: { value: 0.3 },
      uHatchSpacing: { value: 6 },
      uHatchWidth: { value: 1 },
    });
    /** @type {THREE.Color} */
    this.color = this.material.uniforms.uInk.value.set(color);
    this.opacity = opacity;
    this.thickness = thickness;
    this.depthThreshold = depthThreshold;
    this.foldLow = foldLow;
    this.foldHigh = foldHigh;
    this.wobble = wobble;
    this.wobbleScale = wobbleScale;
    this.pressure = pressure;
    this.hatch = hatch;
    this.hatchLight = hatchLight;
    this.hatchDark = hatchDark;
    this.hatchSpacing = hatchSpacing;
    this.hatchWidth = hatchWidth;
    this.fsQuad = new FullScreenQuad(this.material);
  }

  setCamera(camera) {
    this.camera = camera;
    if (this._ownsPrepass) this.prepass.setCamera(camera);
  }

  setSize(width, height) {
    if (this._ownsPrepass) this.prepass.setSize(width, height);
  }

  render(renderer, writeBuffer, readBuffer) {
    if (this._ownsPrepass) {
      this.prepass.setSize(texWidth(readBuffer.texture), texHeight(readBuffer.texture));
      this.prepass.render(renderer);
    }
    const cam = this.camera;
    const u = this.material.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.tNormalDepth.value = this.prepass.texture;
    u.uProjInv.value.copy(cam.projectionMatrixInverse);
    u.uCamWorld.value.copy(cam.matrixWorld);
    u.uProj.value.copy(cam.projectionMatrix);
    present(this, renderer, writeBuffer);
  }

  dispose() {
    this.material.dispose();
    this.fsQuad.dispose();
    if (this._ownsPrepass) this.prepass.dispose();
  }
}
exposeUniforms(InkOutlinePass, "material", {
  opacity: "uOpacity",
  thickness: "uThickness",
  depthThreshold: "uDepthThreshold",
  foldLow: "uFoldLow",
  foldHigh: "uFoldHigh",
  wobble: "uWobble",
  wobbleScale: "uWobbleScale",
  pressure: "uPressure",
  hatch: "uHatch",
  hatchLight: "uHatchLight",
  hatchDark: "uHatchDark",
  hatchSpacing: "uHatchSpacing",
  hatchWidth: "uHatchWidth",
});

// ------------------------------------------------------------------------------------------------ anisotropic Kuwahara

const KUWAHARA_TENSOR_FS = /* glsl */ `
uniform sampler2D tDiffuse;
varying vec2 vUv;
vec3 at(ivec2 p, ivec2 s) { return texelFetch(tDiffuse, clamp(p, ivec2(0), s - 1), 0).rgb; }
void main() {
  ivec2 s = textureSize(tDiffuse, 0);
  ivec2 p = ivec2(vUv * vec2(s));
  vec3 sw = at(p + ivec2(-1, -1), s), so = at(p + ivec2(0, -1), s), se = at(p + ivec2(1, -1), s);
  vec3 we = at(p + ivec2(-1, 0), s), ea = at(p + ivec2(1, 0), s);
  vec3 nw = at(p + ivec2(-1, 1), s), no = at(p + ivec2(0, 1), s), ne = at(p + ivec2(1, 1), s);
  vec3 dx = (se + 2.0 * ea + ne - sw - 2.0 * we - nw) * 0.25;
  vec3 dy = (nw + 2.0 * no + ne - sw - 2.0 * so - se) * 0.25;
  gl_FragColor = vec4(dot(dx, dx), dot(dx, dy), dot(dy, dy), 1.0);
}`;

const KUWAHARA_SMOOTH_FS = /* glsl */ `
uniform sampler2D tSrc;
uniform ivec2 uStep;
uniform float uSigma;
varying vec2 vUv;
void main() {
  ivec2 s = textureSize(tSrc, 0);
  ivec2 p = ivec2(vUv * vec2(s));
  float sigma = max(uSigma, 0.05);
  int r = int(ceil(2.5 * sigma));
  float k = -0.5 / (sigma * sigma);
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (int i = -r; i <= r; i++) {
    float w = exp(float(i * i) * k);
    acc += w * texelFetch(tSrc, clamp(p + uStep * i, ivec2(0), s - 1), 0);
    wsum += w;
  }
  gl_FragColor = acc / wsum;
}`;

const KUWAHARA_FILTER_FS = /* glsl */ `
#define SECTORS 8
const vec2 SECTOR_AXES[SECTORS] = vec2[SECTORS](
  vec2(1.0, 0.0), vec2(0.70710678, 0.70710678), vec2(0.0, 1.0), vec2(-0.70710678, 0.70710678),
  vec2(-1.0, 0.0), vec2(-0.70710678, -0.70710678), vec2(0.0, -1.0), vec2(0.70710678, -0.70710678));
uniform sampler2D tDiffuse;
uniform sampler2D tTensor;
uniform float uRadius;
uniform float uAlpha;
uniform float uSharpness;
uniform float uVarianceScale;
// Sector polynomial: zero on the unit circle at ±3π/16 from the sector axis (1.5 × the half sector angle, so
// neighbouring sectors overlap); ζ = 2 / radius keeps every sector alive at the centre.
const float GAMMA = 0.58904862;
varying vec2 vUv;
void main() {
  float radius = max(uRadius, 1.0), alpha = max(uAlpha, 1e-3);
  float zeta = 2.0 / radius;
  float eta = (zeta + cos(GAMMA)) / (sin(GAMMA) * sin(GAMMA));
  ivec2 s = textureSize(tDiffuse, 0);
  ivec2 p = ivec2(vUv * vec2(s));
  vec3 t = texelFetch(tTensor, p, 0).xyz;
  float root = sqrt((t.x - t.z) * (t.x - t.z) + 4.0 * t.y * t.y);
  float lMajor = 0.5 * (t.x + t.z + root), lMinor = 0.5 * (t.x + t.z - root);
  // Tangent = eigenvector of the smaller eigenvalue (direction of least colour change).
  vec2 tangent = vec2(lMajor - t.x, -t.y);
  float tl = length(tangent);
  tangent = tl > 1e-12 ? tangent / tl : vec2(1.0, 0.0);
  vec2 normal = vec2(-tangent.y, tangent.x);
  float sum = lMajor + lMinor;
  float anisotropy = sum > 1e-12 ? (lMajor - lMinor) / sum : 0.0;
  float a = radius * (alpha + anisotropy) / alpha;
  float b = radius * alpha / (alpha + anisotropy);
  int hx = int(ceil(sqrt(a * a * tangent.x * tangent.x + b * b * tangent.y * tangent.y)));
  int hy = int(ceil(sqrt(a * a * tangent.y * tangent.y + b * b * tangent.x * tangent.x)));

  vec3 mean[SECTORS];
  vec3 sq[SECTORS];
  float wt[SECTORS];
  for (int k = 0; k < SECTORS; k++) { mean[k] = vec3(0.0); sq[k] = vec3(0.0); wt[k] = 0.0; }

  for (int j = -hy; j <= hy; j++) {
    for (int i = -hx; i <= hx; i++) {
      vec2 d = vec2(float(i), float(j));
      vec2 v = vec2(dot(d, tangent) / a, dot(d, normal) / b);   // ellipse -> unit disc
      float r2 = dot(v, v);
      if (r2 > 1.0) continue;
      vec3 c = texelFetch(tDiffuse, clamp(p + ivec2(i, j), ivec2(0), s - 1), 0).rgb;
      float g = exp(-2.0 * r2);
      for (int k = 0; k < SECTORS; k++) {
        vec2 ax = SECTOR_AXES[k];
        float x = dot(v, ax), y = dot(v, vec2(-ax.y, ax.x));
        float z = max(0.0, x + zeta - eta * y * y);   // polynomial sector weight
        float w = z * z * g;
        mean[k] += c * w;
        sq[k] += c * c * w;
        wt[k] += w;
      }
    }
  }

  vec3 outc = vec3(0.0);
  float norm = 0.0;
  for (int k = 0; k < SECTORS; k++) {
    if (wt[k] <= 0.0) continue;
    vec3 m = mean[k] / wt[k];
    vec3 var = abs(sq[k] / wt[k] - m * m);
    float sigma2 = (var.r + var.g + var.b) * uVarianceScale;
    float w = 1.0 / (1.0 + pow(max(sigma2, 1e-20), 0.5 * uSharpness));
    outc += w * m;
    norm += w;
  }
  vec4 src = texelFetch(tDiffuse, p, 0);
  gl_FragColor = vec4(norm > 0.0 ? outc / norm : src.rgb, src.a);
}`;

/**
 * Anisotropic Kuwahara painterly filter (Kyprianidis et al. 2009, polynomial sector weights 2010): a Sobel structure
 * tensor smoothed by a Gaussian of `tensorSigma` px steers an ellipse of base `radius` px that stretches along edges
 * by the local anisotropy (`alpha` = eccentricity tuning). Eight overlapping sectors are averaged with weights
 * `1 / (1 + (varianceScale · σ²)^(sharpness/2))`, so flat noisy areas flatten while edges stay hard.
 * Cost grows with radius² (≈ 4·radius² taps × 8 sectors per pixel). Every parameter is a live uniform accessor.
 */
export class KuwaharaPass extends Pass {
  /** @param {{ radius?: number, sharpness?: number, tensorSigma?: number, alpha?: number, varianceScale?: number }} [options] */
  constructor({ radius = 4, sharpness = 8, tensorSigma = 2, alpha = 1, varianceScale = 255 } = {}) {
    super();
    this.tensorMaterial = fsMaterial(KUWAHARA_TENSOR_FS, { tDiffuse: { value: null } });
    this.smoothMaterial = fsMaterial(KUWAHARA_SMOOTH_FS, {
      tSrc: { value: null },
      uStep: { value: new Int32Array(2) },
      uSigma: { value: 2 },
    });
    this.filterMaterial = fsMaterial(KUWAHARA_FILTER_FS, {
      tDiffuse: { value: null },
      tTensor: { value: null },
      uRadius: { value: 4 },
      uAlpha: { value: 1 },
      uSharpness: { value: 8 },
      uVarianceScale: { value: 255 },
    });
    this.radius = radius;
    this.sharpness = sharpness;
    this.tensorSigma = tensorSigma;
    this.alpha = alpha;
    this.varianceScale = varianceScale;
    this.fsQuad = new FullScreenQuad(this.tensorMaterial);
    this._tensorA = makeTarget(THREE.HalfFloatType, THREE.NearestFilter);
    this._tensorB = makeTarget(THREE.HalfFloatType, THREE.NearestFilter);
  }

  render(renderer, writeBuffer, readBuffer) {
    const w = texWidth(readBuffer.texture), h = texHeight(readBuffer.texture);
    fitTarget(this._tensorA, w, h);
    fitTarget(this._tensorB, w, h);
    const quad = this.fsQuad;

    this.tensorMaterial.uniforms.tDiffuse.value = readBuffer.texture;
    quad.material = this.tensorMaterial;
    renderer.setRenderTarget(this._tensorA);
    quad.render(renderer);

    const sm = this.smoothMaterial.uniforms;
    quad.material = this.smoothMaterial;
    sm.tSrc.value = this._tensorA.texture;
    sm.uStep.value[0] = 1;
    sm.uStep.value[1] = 0;
    renderer.setRenderTarget(this._tensorB);
    quad.render(renderer);
    sm.tSrc.value = this._tensorB.texture;
    sm.uStep.value[0] = 0;
    sm.uStep.value[1] = 1;
    renderer.setRenderTarget(this._tensorA);
    quad.render(renderer);

    const fu = this.filterMaterial.uniforms;
    fu.tDiffuse.value = readBuffer.texture;
    fu.tTensor.value = this._tensorA.texture;
    quad.material = this.filterMaterial;
    present(this, renderer, writeBuffer);
  }

  dispose() {
    this.tensorMaterial.dispose();
    this.smoothMaterial.dispose();
    this.filterMaterial.dispose();
    this._tensorA.dispose();
    this._tensorB.dispose();
    this.fsQuad.dispose();
  }
}
exposeUniforms(KuwaharaPass, "smoothMaterial", { tensorSigma: "uSigma" });
exposeUniforms(KuwaharaPass, "filterMaterial", {
  radius: "uRadius",
  alpha: "uAlpha",
  sharpness: "uSharpness",
  varianceScale: "uVarianceScale",
});

// ------------------------------------------------------------------------------------------------------- pixel art

/** Maximum palette size accepted by `PixelArtPass`. */
export const PIXEL_ART_MAX_PALETTE = 64;
const MAX_BLOCK = 16;

/** Default 16-colour palette (sRGB hex) for `PixelArtPass`. */
export const DEFAULT_PIXEL_PALETTE = Object.freeze([
  0x14121a, 0x2b2d4a, 0x3d5f8a, 0x6fa5c9, 0x2e6b5a, 0x5fa05a, 0xa9c768, 0x6b5a3e,
  0xa8804f, 0xe0c38a, 0xf4ecd6, 0x8c3b3b, 0xd0663c, 0xf0a848, 0x7a4f8a, 0x8a8a96,
]);

const GLSL_OKLAB = /* glsl */ `
vec3 linearToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  vec3 r = pow(max(vec3(l, m, s), 0.0), vec3(1.0 / 3.0));
  return vec3(
    0.2104542553 * r.x + 0.7936177850 * r.y - 0.0040720468 * r.z,
    1.9779984951 * r.x - 2.4285922050 * r.y + 0.4505937099 * r.z,
    0.0259040371 * r.x + 0.7827717662 * r.y - 0.8086757660 * r.z);
}`;

function linearToOklabJs(r, g, b, out) {
  const l = Math.cbrt(Math.max(0, 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b));
  const m = Math.cbrt(Math.max(0, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b));
  const s = Math.cbrt(Math.max(0, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b));
  out.set(
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  );
  return out;
}

const PIXEL_QUANTIZE_FS = /* glsl */ `
#define MAX_PALETTE ${PIXEL_ART_MAX_PALETTE}
#define MAX_BLOCK ${MAX_BLOCK}
uniform sampler2D tDiffuse;
uniform int uPixel;
uniform vec2 uOffset;
uniform vec3 uPaletteLab[MAX_PALETTE];
uniform int uCount;
uniform float uDither;
uniform float uSrgb;
const float BAYER4[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
${GLSL_OKLAB}
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(tDiffuse, 0);
  ivec2 base = cell * uPixel - ivec2(mod(floor(uOffset + 0.5), float(uPixel)));
  vec3 sum = vec3(0.0);
  float n = 0.0;
  for (int j = 0; j < MAX_BLOCK; j++) {
    if (j >= uPixel) break;
    for (int i = 0; i < MAX_BLOCK; i++) {
      if (i >= uPixel) break;
      ivec2 q = base + ivec2(i, j);
      if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
      sum += texelFetch(tDiffuse, q, 0).rgb;
      n += 1.0;
    }
  }
  vec3 c = sum / max(n, 1.0);
  float threshold = (BAYER4[(cell.y & 3) * 4 + (cell.x & 3)] + 0.5) / 16.0 - 0.5;
  c = max(c + threshold * uDither, 0.0);
  vec3 lab = linearToOklab(uSrgb > 0.5 ? srgbToLinear(min(c, 1.0)) : c);
  int best = 0;
  float bestD = 1e30;
  for (int k = 0; k < MAX_PALETTE; k++) {
    if (k >= uCount) break;
    vec3 d = lab - uPaletteLab[k];
    float dd = dot(d, d);
    if (dd < bestD) { bestD = dd; best = k; }
  }
  gl_FragColor = vec4(float(best), 0.0, 0.0, 1.0);
}`;

const PIXEL_UPSCALE_FS = /* glsl */ `
#define MAX_PALETTE ${PIXEL_ART_MAX_PALETTE}
uniform sampler2D tIndex;
uniform int uPixel;
uniform vec2 uOffset;
uniform vec3 uPalette[MAX_PALETTE];
varying vec2 vUv;
void main() {
  ivec2 cell = (ivec2(gl_FragCoord.xy) + ivec2(mod(floor(uOffset + 0.5), float(uPixel)))) / uPixel;
  int k = int(texelFetch(tIndex, cell, 0).r + 0.5);
  gl_FragColor = vec4(uPalette[k], 1.0);
}`;

/**
 * Pixel-art look: averages `pixelSize`² blocks into a low-resolution grid, adds 4×4 ordered (Bayer) dither of
 * amplitude `dither`, snaps each block to the nearest palette colour in OKLab and upscales by the integer block
 * size, so every output pixel is exactly a palette colour and constant inside its block. `colorSpace: "srgb"`
 * (default) expects display-referred input (`stack.insertPass(pass, { after: "output" })`) and writes the palette's
 * sRGB values; `"linear"` works on linear input and writes linear palette values. `offset` (px, taken modulo
 * `pixelSize`) shifts the block grid, e.g. to keep it locked to a snapped camera. `pixelSize` is an integer in
 * 1..16. Every parameter is a live accessor onto the shader uniforms.
 */
export class PixelArtPass extends Pass {
  /**
   * @param {{ pixelSize?: number, palette?: THREE.ColorRepresentation[], dither?: number,
   *   colorSpace?: "srgb" | "linear" }} [options]
   */
  constructor({ pixelSize = 4, palette = DEFAULT_PIXEL_PALETTE, dither = 0.06, colorSpace = "srgb" } = {}) {
    super();
    this._paletteLab = Array.from({ length: PIXEL_ART_MAX_PALETTE }, () => new THREE.Vector3());
    this._palette = Array.from({ length: PIXEL_ART_MAX_PALETTE }, () => new THREE.Vector3());
    const offset = new THREE.Vector2();
    this.quantizeMaterial = fsMaterial(PIXEL_QUANTIZE_FS, {
      tDiffuse: { value: null },
      uPixel: { value: 4 },
      uOffset: { value: offset },
      uPaletteLab: { value: this._paletteLab },
      uCount: { value: 0 },
      uDither: { value: 0 },
      uSrgb: { value: 1 },
    });
    this.upscaleMaterial = fsMaterial(PIXEL_UPSCALE_FS, {
      tIndex: { value: null },
      uPixel: { value: 4 },
      uOffset: { value: offset },
      uPalette: { value: this._palette },
    });
    /** Block-grid offset in output pixels (shared by both shader stages). */
    this.offset = offset;
    this._paletteSource = [];
    this._colorSpace = colorSpace === "linear" ? "linear" : "srgb";
    this.pixelSize = pixelSize;
    this.dither = dither;
    this.setPalette(palette);
    this.fsQuad = new FullScreenQuad(this.quantizeMaterial);
    this._index = makeTarget(THREE.HalfFloatType, THREE.NearestFilter);
    this._indexKey = new Int32Array(3); // w, h, pixelSize the index target was sized for
  }

  /** Block size in output pixels (integer, 1..16). */
  get pixelSize() {
    return this.quantizeMaterial.uniforms.uPixel.value;
  }

  set pixelSize(v) {
    const ps = Math.min(MAX_BLOCK, Math.max(1, Math.round(v)));
    this.quantizeMaterial.uniforms.uPixel.value = ps;
    this.upscaleMaterial.uniforms.uPixel.value = ps;
  }

  /** `"srgb"` (display-referred input/output) or `"linear"`. */
  get colorSpace() {
    return this._colorSpace;
  }

  set colorSpace(v) {
    this._colorSpace = v === "linear" ? "linear" : "srgb";
    this.quantizeMaterial.uniforms.uSrgb.value = this._colorSpace === "srgb" ? 1 : 0;
    this._syncPalette();
  }

  /** Replaces the palette (1..64 colours; hex, CSS strings or `THREE.Color`). */
  setPalette(colors) {
    if (!colors?.length || colors.length > PIXEL_ART_MAX_PALETTE) {
      throw new RangeError(`PixelArtPass palette needs 1..${PIXEL_ART_MAX_PALETTE} colours`);
    }
    this._paletteSource = Array.from(colors, (c) => new THREE.Color(c));
    this.quantizeMaterial.uniforms.uCount.value = colors.length;
    this._syncPalette();
  }

  /** Current palette as `THREE.Color`s (linear working values, like any `THREE.Color`). */
  get palette() {
    return this._paletteSource;
  }

  _syncPalette() {
    const srgb = this._colorSpace === "srgb";
    const tmp = { r: 0, g: 0, b: 0 };
    const src = this._paletteSource;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      linearToOklabJs(c.r, c.g, c.b, this._paletteLab[i]);
      if (srgb) {
        c.getRGB(tmp, THREE.SRGBColorSpace);
        this._palette[i].set(tmp.r, tmp.g, tmp.b);
      } else {
        this._palette[i].set(c.r, c.g, c.b);
      }
    }
  }

  render(renderer, writeBuffer, readBuffer) {
    const ps = this.pixelSize;
    const w = texWidth(readBuffer.texture), h = texHeight(readBuffer.texture);
    const key = this._indexKey;
    if (key[0] !== w || key[1] !== h || key[2] !== ps) {
      // One spare cell per axis covers any grid offset.
      fitTarget(this._index, Math.floor((w - 1) / ps) + 2, Math.floor((h - 1) / ps) + 2);
      key[0] = w;
      key[1] = h;
      key[2] = ps;
    }
    this.quantizeMaterial.uniforms.tDiffuse.value = readBuffer.texture;
    this.fsQuad.material = this.quantizeMaterial;
    renderer.setRenderTarget(this._index);
    this.fsQuad.render(renderer);

    this.upscaleMaterial.uniforms.tIndex.value = this._index.texture;
    this.fsQuad.material = this.upscaleMaterial;
    present(this, renderer, writeBuffer);
  }

  dispose() {
    this.quantizeMaterial.dispose();
    this.upscaleMaterial.dispose();
    this._index.dispose();
    this.fsQuad.dispose();
  }
}
exposeUniforms(PixelArtPass, "quantizeMaterial", { dither: "uDither" });
