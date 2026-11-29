// Per-pixel motion-vector / depth G-buffer (TODO BT1) for temporal upscaling and frame interpolation.
// Renders the scene once with an override `ShaderMaterial` into a half-float target holding
// `(uvCurrent - uvPrevious).xy, linear view depth, dynamic flag)`. Previous transforms are tracked per object:
// model matrix (Mesh), per-instance matrices (InstancedMesh, fetched by `gl_InstanceID` from a float texture)
// and bone matrices (SkinnedMesh, previous bone texture with three's layout). Rasterization may be offset by a
// sub-pixel camera jitter while the motion vectors stay jitter-free; background pixels get rotation-only
// (infinitely distant) camera motion. Optional shadow-mask pass (`THREE.ShadowMaterial` override, mip-mapped)
// feeds the shadow optical flow of Yang et al., "Lightweight, Edge-Aware, and Temporally Consistent
// Supersampling for Mobile Real-Time Rendering", ACM TOG 44(6) (SIGGRAPH Asia 2025), DOI 10.1145/3763348.
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

const _savedProj = new THREE.Matrix4();
const _savedProjInv = new THREE.Matrix4();
const _viewProj = new THREE.Matrix4();
const _invViewProj = new THREE.Matrix4();
const _camPos = new THREE.Vector3();
const _clearColor = new THREE.Color();

/**
 * Offsets `camera.projectionMatrix` (and its inverse) so the rasterized image moves by
 * `(jitterX, jitterY)` pixels (+x right, +y up) on a `width × height` target.
 * Call `camera.updateProjectionMatrix()` (or restore a saved copy) to undo it.
 */
export function applyProjectionJitter(camera, jitterX, jitterY, width, height) {
  const e = camera.projectionMatrix.elements;
  if (camera.isOrthographicCamera) {
    e[12] += (2 * jitterX) / width;
    e[13] += (2 * jitterY) / height;
  } else {
    e[8] -= (2 * jitterX) / width;
    e[9] -= (2 * jitterY) / height;
  }
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

/** Halton low-discrepancy value of `index` (1-based) in `base`, in [0, 1). */
export function halton(index, base) {
  let f = 1;
  let r = 0;
  let i = index;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

/**
 * Renders `scene` from `camera` into the renderer's current render target with the projection jittered by
 * `(jx, jy)` pixels on a `w × h` target, then restores the projection. Allocation-free.
 */
export function renderWithJitter(renderer, scene, camera, jx, jy, w, h) {
  if (jx === 0 && jy === 0) {
    renderer.render(scene, camera);
    return;
  }
  _savedProj.copy(camera.projectionMatrix);
  _savedProjInv.copy(camera.projectionMatrixInverse);
  applyProjectionJitter(camera, jx, jy, w, h);
  try {
    renderer.render(scene, camera);
  } finally {
    camera.projectionMatrix.copy(_savedProj);
    camera.projectionMatrixInverse.copy(_savedProjInv);
  }
}

function instancesMoved(prev, cur, count) {
  for (let i = 0, l = count * 16; i < l; i++) {
    if (prev[i] !== cur[i]) return true;
  }
  return false;
}

const VELOCITY_VERTEX = /* glsl */ `
#include <common>
#include <batching_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
uniform mat4 uCurViewProj;
uniform mat4 uPrevViewProj;
uniform mat4 uPrevModelMatrix;
uniform highp sampler2D uPrevBoneTexture;
uniform highp sampler2D uPrevInstanceTexture;
uniform int uPrevInstanceCols;
uniform bool uHasPrevBones;
uniform bool uHasPrevInstances;
uniform bool uSkip;
out vec4 vCurClip;
out vec4 vPrevClip;
out float vViewZ;

#ifdef USE_SKINNING
mat4 getPrevBoneMatrix(const in float i) {
  int size = textureSize(uPrevBoneTexture, 0).x;
  int j = int(i) * 4;
  int x = j % size;
  int y = j / size;
  return mat4(
    texelFetch(uPrevBoneTexture, ivec2(x, y), 0),
    texelFetch(uPrevBoneTexture, ivec2(x + 1, y), 0),
    texelFetch(uPrevBoneTexture, ivec2(x + 2, y), 0),
    texelFetch(uPrevBoneTexture, ivec2(x + 3, y), 0));
}
#endif

void main() {
  if (uSkip) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vCurClip = vec4(0.0, 0.0, 0.0, 1.0);
    vPrevClip = vCurClip;
    vViewZ = 0.0;
    return;
  }
  #include <batching_vertex>
  #include <skinbase_vertex>
  #include <morphinstance_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  vec3 restPos = transformed;
  #include <skinning_vertex>
  vec3 prevPos = transformed;
  #ifdef USE_SKINNING
  if (uHasPrevBones) {
    vec4 sv = bindMatrix * vec4(restPos, 1.0);
    vec4 sk = getPrevBoneMatrix(skinIndex.x) * sv * skinWeight.x
            + getPrevBoneMatrix(skinIndex.y) * sv * skinWeight.y
            + getPrevBoneMatrix(skinIndex.z) * sv * skinWeight.z
            + getPrevBoneMatrix(skinIndex.w) * sv * skinWeight.w;
    prevPos = (bindMatrixInverse * sk).xyz;
  }
  #endif
  vec4 local = vec4(transformed, 1.0);
  vec4 prevLocal = vec4(prevPos, 1.0);
  #ifdef USE_BATCHING
  local = batchingMatrix * local;
  prevLocal = batchingMatrix * prevLocal;
  #endif
  #ifdef USE_INSTANCING
  local = instanceMatrix * local;
  if (uHasPrevInstances) {
    int col = (gl_InstanceID % uPrevInstanceCols) * 4;
    int row = gl_InstanceID / uPrevInstanceCols;
    mat4 pim = mat4(
      texelFetch(uPrevInstanceTexture, ivec2(col, row), 0),
      texelFetch(uPrevInstanceTexture, ivec2(col + 1, row), 0),
      texelFetch(uPrevInstanceTexture, ivec2(col + 2, row), 0),
      texelFetch(uPrevInstanceTexture, ivec2(col + 3, row), 0));
    prevLocal = pim * prevLocal;
  } else {
    prevLocal = instanceMatrix * prevLocal;
  }
  #endif
  vec4 world = modelMatrix * local;
  vec4 prevWorld = uPrevModelMatrix * prevLocal;
  vec4 viewPos = viewMatrix * world;
  gl_Position = projectionMatrix * viewPos;
  vCurClip = uCurViewProj * world;
  vPrevClip = uPrevViewProj * prevWorld;
  vViewZ = -viewPos.z;
}
`;

const VELOCITY_FRAGMENT = /* glsl */ `
uniform float uDynamic;
in vec4 vCurClip;
in vec4 vPrevClip;
in float vViewZ;
layout(location = 0) out vec4 outVelocity;
void main() {
  vec2 cur = vCurClip.xy / vCurClip.w;
  vec2 prev = vPrevClip.xy / vPrevClip.w;
  outVelocity = vec4((cur - prev) * 0.5, vViewZ, uDynamic);
}
`;

const BACKGROUND_FRAGMENT = /* glsl */ `
uniform mat4 uInvCurViewProj;
uniform mat4 uPrevViewProj;
uniform vec3 uCamPos;
uniform vec2 uJitterNdc;
uniform float uFar;
in vec2 vUv;
layout(location = 0) out vec4 outVelocity;
void main() {
  vec2 ndc = vUv * 2.0 - 1.0 - uJitterNdc;
  vec4 p = uInvCurViewProj * vec4(ndc, 1.0, 1.0);
  vec3 dir = p.xyz / p.w - uCamPos;
  vec4 prevClip = uPrevViewProj * vec4(dir, 0.0);
  vec2 prev = prevClip.xy / prevClip.w;
  outVelocity = vec4(prevClip.w > 0.0 ? (ndc - prev) * 0.5 : vec2(0.0), uFar, 0.0);
}
`;

const FSQ_VERTEX = /* glsl */ `
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/**
 * Motion-vector + depth buffer with per-object previous-transform tracking (Mesh, InstancedMesh, SkinnedMesh).
 *
 * `texture` (RGBA half float, linear-filtered): `.xy` = `uvCurrent - uvPrevious` in UV units (jitter-free),
 * `.z` = linear view depth (camera far for background), `.w` = 1 on dynamic (self-moving / skinned) objects.
 * Call `render(scene, camera, jitterX, jitterY)` once per frame with the camera's *unjittered* projection;
 * the jitter (pixels of this buffer) is applied only to rasterization so it matches a jittered color pass.
 */
export class VelocityBuffer {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {{ width?: number, height?: number, shadowMask?: boolean, includeTransparent?: boolean }} [options]
   */
  constructor(renderer, { width = 256, height = 256, shadowMask = false, includeTransparent = false } = {}) {
    this.renderer = renderer;
    this.width = Math.max(1, width | 0);
    this.height = Math.max(1, height | 0);
    this.includeTransparent = includeTransparent;
    this.frame = 0;
    this.target = new THREE.WebGLRenderTarget(this.width, this.height, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      generateMipmaps: false,
    });
    this.target.texture.name = "VelocityBuffer";
    this.shadowTarget = shadowMask ? this._makeShadowTarget() : null;

    this._states = new WeakMap();
    this._ownedTextures = new Set();
    this._touched = [];
    this._touchedCount = 0;
    this._prevViewProj = new THREE.Matrix4();
    this._curViewProj = new THREE.Matrix4();
    this._hasPrevCamera = false;
    this._identity = new THREE.Matrix4();
    this._dummyTex = new THREE.DataTexture(new Float32Array(16), 4, 1, THREE.RGBAFormat, THREE.FloatType);
    this._dummyTex.needsUpdate = true;

    this.material = new THREE.ShaderMaterial({
      name: "VelocityBufferMaterial",
      glslVersion: THREE.GLSL3,
      uniforms: {
        uCurViewProj: { value: this._curViewProj },
        uPrevViewProj: { value: this._prevViewProj },
        uPrevModelMatrix: { value: new THREE.Matrix4() },
        uPrevBoneTexture: { value: this._dummyTex },
        uPrevInstanceTexture: { value: this._dummyTex },
        uPrevInstanceCols: { value: 1 },
        uHasPrevBones: { value: false },
        uHasPrevInstances: { value: false },
        uSkip: { value: false },
        uDynamic: { value: 0 },
      },
      vertexShader: VELOCITY_VERTEX,
      fragmentShader: VELOCITY_FRAGMENT,
    });
    this.material.onBeforeRender = (r, s, c, g, object) => this._bindObject(object);

    this._bgQuad = new FullScreenQuad(new THREE.ShaderMaterial({
      name: "VelocityBackground",
      glslVersion: THREE.GLSL3,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uInvCurViewProj: { value: new THREE.Matrix4() },
        uPrevViewProj: { value: this._prevViewProj },
        uCamPos: { value: new THREE.Vector3() },
        uJitterNdc: { value: new THREE.Vector2() },
        uFar: { value: 1000 },
      },
      vertexShader: FSQ_VERTEX,
      fragmentShader: BACKGROUND_FRAGMENT,
    }));

    this._shadowMaterial = new THREE.ShadowMaterial({ color: 0xffffff, opacity: 1, transparent: false });
    this._shadowMaterial.blending = THREE.NoBlending;
  }

  /** Velocity texture (`.xy` motion in UV units, `.z` view depth, `.w` dynamic flag). */
  get texture() {
    return this.target.texture;
  }

  /** Mip-mapped shadow mask (`.a` = 1 where the surface is in shadow), or `null` without `shadowMask: true`. */
  get shadowTexture() {
    return this.shadowTarget ? this.shadowTarget.texture : null;
  }

  _makeShadowTarget() {
    return new THREE.WebGLRenderTarget(this.width, this.height, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: true,
      depthBuffer: true,
    });
  }

  setSize(width, height) {
    this.width = Math.max(1, width | 0);
    this.height = Math.max(1, height | 0);
    this.target.setSize(this.width, this.height);
    this.shadowTarget?.setSize(this.width, this.height);
  }

  /** Forgets all previous transforms; the next frame reports camera-only motion of zero. */
  reset() {
    this._states = new WeakMap();
    for (const t of this._ownedTextures) t.dispose();
    this._ownedTextures.clear();
    this._hasPrevCamera = false;
  }

  _stateFor(object) {
    let s = this._states.get(object);
    if (!s) {
      s = {
        frame: -1,
        prevMatrix: object.matrixWorld.clone(),
        hasPrev: false,
        moved: false,
        bones: null,
        boneTex: null,
        inst: null,
        instTex: null,
        instCols: 1,
      };
      this._states.set(object, s);
    }
    return s;
  }

  _bindObject(object) {
    const u = this.material.uniforms;
    const mat = Array.isArray(object.material) ? object.material[0] : object.material;
    const skip = !object.isMesh || object.isSprite || (!this.includeTransparent && mat && mat.transparent === true);
    u.uSkip.value = skip;
    this.material.uniformsNeedUpdate = true;
    if (skip) return;
    this.material.side = mat ? mat.side : THREE.FrontSide;
    const s = this._stateFor(object);
    if (s.frame !== this.frame) {
      s.frame = this.frame;
      if (this._touchedCount < this._touched.length) this._touched[this._touchedCount] = object;
      else this._touched.push(object);
      this._touchedCount++;
      if (object.isInstancedMesh) s.moved = s.hasPrev && s.inst !== null && instancesMoved(s.inst, object.instanceMatrix.array, object.count);
    }
    u.uPrevModelMatrix.value = s.hasPrev ? s.prevMatrix : object.matrixWorld;
    let dynamic = s.hasPrev && !s.prevMatrix.equals(object.matrixWorld);
    u.uHasPrevBones.value = false;
    u.uHasPrevInstances.value = false;
    u.uPrevBoneTexture.value = this._dummyTex;
    u.uPrevInstanceTexture.value = this._dummyTex;
    if (object.isSkinnedMesh && object.skeleton) {
      dynamic = true;
      if (s.hasPrev && s.boneTex && s.bones.length === object.skeleton.boneMatrices.length) {
        u.uHasPrevBones.value = true;
        u.uPrevBoneTexture.value = s.boneTex;
      }
    }
    if (object.isInstancedMesh) {
      if (s.hasPrev && s.instTex && s.inst.length >= object.count * 16) {
        u.uHasPrevInstances.value = true;
        u.uPrevInstanceTexture.value = s.instTex;
        u.uPrevInstanceCols.value = s.instCols;
      }
      if (s.moved) dynamic = true;
    }
    if (object.userData && typeof object.userData.dynamic === "boolean") dynamic = object.userData.dynamic;
    u.uDynamic.value = dynamic ? 1 : 0;
  }

  _commitObject(object) {
    const s = this._states.get(object);
    if (!s) return;
    s.prevMatrix.copy(object.matrixWorld);
    s.hasPrev = true;
    if (object.isSkinnedMesh && object.skeleton) {
      const src = object.skeleton.boneMatrices;
      const size = Math.max(4, Math.ceil(Math.sqrt(src.length / 4) / 4) * 4);
      if (!s.boneTex || s.boneTex.image.width !== size) {
        if (s.boneTex) {
          s.boneTex.dispose();
          this._ownedTextures.delete(s.boneTex);
        }
        s.bones = new Float32Array(size * size * 4);
        s.boneTex = new THREE.DataTexture(s.bones, size, size, THREE.RGBAFormat, THREE.FloatType);
        this._ownedTextures.add(s.boneTex);
      }
      s.bones.set(src);
      s.boneTex.needsUpdate = true;
    }
    if (object.isInstancedMesh) {
      const src = object.instanceMatrix.array;
      const n = object.count;
      if (!s.instTex || s.inst.length < n * 16) {
        if (s.instTex) {
          s.instTex.dispose();
          this._ownedTextures.delete(s.instTex);
        }
        const cols = Math.max(1, Math.min(n, 256));
        const rows = Math.max(1, Math.ceil(n / cols));
        s.inst = new Float32Array(cols * rows * 16);
        s.instCols = cols;
        s.instTex = new THREE.DataTexture(s.inst, cols * 4, rows, THREE.RGBAFormat, THREE.FloatType);
        this._ownedTextures.add(s.instTex);
      }
      s.inst.set(src.subarray(0, n * 16));
      s.instTex.needsUpdate = true;
    }
  }

  /**
   * Renders motion vectors + depth for `scene` seen by `camera` (unjittered projection), rasterized with a
   * `(jitterX, jitterY)` pixel offset, then stores the current transforms as next frame's "previous" state.
   */
  render(scene, camera, jitterX = 0, jitterY = 0) {
    const renderer = this.renderer;
    scene.updateMatrixWorld();
    if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
    _viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._curViewProj.copy(_viewProj);
    if (!this._hasPrevCamera) this._prevViewProj.copy(_viewProj);

    const bg = this._bgQuad.material.uniforms;
    _invViewProj.copy(_viewProj).invert();
    bg.uInvCurViewProj.value.copy(_invViewProj);
    bg.uCamPos.value.copy(_camPos.setFromMatrixPosition(camera.matrixWorld));
    bg.uJitterNdc.value.set((2 * jitterX) / this.width, (2 * jitterY) / this.height);
    bg.uFar.value = camera.far;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevOverride = scene.overrideMaterial;
    const prevBackground = scene.background;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(_clearColor);

    this._touchedCount = 0;
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    this._bgQuad.render(renderer);
    renderer.autoClear = false;
    renderer.shadowMap.autoUpdate = false;
    scene.overrideMaterial = this.material;
    scene.background = null;
    try {
      renderWithJitter(renderer, scene, camera, jitterX, jitterY, this.width, this.height);
    } finally {
      scene.overrideMaterial = prevOverride;
      scene.background = prevBackground;
      renderer.autoClear = prevAutoClear;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      renderer.setClearColor(_clearColor, prevAlpha);
      renderer.setRenderTarget(prevTarget);
    }

    for (let i = 0; i < this._touchedCount; i++) {
      this._commitObject(this._touched[i]);
      this._touched[i] = null;
    }
    this._prevViewProj.copy(this._curViewProj);
    this._hasPrevCamera = true;
    this.frame++;
    return this.target.texture;
  }

  /**
   * Renders the shadow mask (`.a` = shadowed fraction from three's shadow maps) with the same jitter into
   * `shadowTarget` (created on first use) and regenerates its mips. Used as the optical-flow input of
   * `FrameInterpolator`.
   */
  renderShadowMask(scene, camera, jitterX = 0, jitterY = 0) {
    if (!this.shadowTarget) this.shadowTarget = this._makeShadowTarget();
    const renderer = this.renderer;
    const prevTarget = renderer.getRenderTarget();
    const prevOverride = scene.overrideMaterial;
    const prevBackground = scene.background;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(_clearColor);
    renderer.setRenderTarget(this.shadowTarget);
    renderer.setClearColor(0x000000, 0);
    scene.overrideMaterial = this._shadowMaterial;
    scene.background = null;
    try {
      renderer.clear(true, true, false);
      renderWithJitter(renderer, scene, camera, jitterX, jitterY, this.width, this.height);
    } finally {
      scene.overrideMaterial = prevOverride;
      scene.background = prevBackground;
      renderer.setClearColor(_clearColor, prevAlpha);
      renderer.setRenderTarget(prevTarget);
    }
    return this.shadowTarget.texture;
  }

  dispose() {
    this.target.dispose();
    this.shadowTarget?.dispose();
    this.material.dispose();
    this._bgQuad.material.dispose();
    this._bgQuad.dispose();
    this._shadowMaterial.dispose();
    this._dummyTex.dispose();
    for (const t of this._ownedTextures) t.dispose();
    this._ownedTextures.clear();
    this._states = new WeakMap();
  }
}
