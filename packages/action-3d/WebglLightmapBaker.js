// UV-Space Monte Carlo Path-Traced Lightmap Baker (`WebglLightmapBaker`):
//   - Fills the foundational lightmap baker gap in `TODO.md` Section 0 & G7 (`Stage.js` `lightMap` slot + `encodeParametricRgbvLightmap`).
//   - Pure classical Monte Carlo radiosity / path tracing on WebGL2 (`#version 300 es` + `GpuSceneBVH` hardware texture BVH):
//       1. `packLightmapAtlasUvs(meshes)`: Non-overlapping per-triangle UV1 (`uv1`) chart unwrapper with gutter padding
//       2. UV-Space G-Buffer Pass: Rasterizes world `position` & geometric `normal` into UV-atlas `RGBA32F` MRT
//       3. Gutter Seam Dilation Pass: Expands valid texel positions/normals outward into chart borders
//       4. Progressive Stratified Cosine-Weighted Hemisphere + Sun Soft-Shadow + Local Lights Accumulation Pass
//          separating 3 HDR light groups (`sunGroup`, `skyGroup`, `localGroup`) ready for `encodeParametricRgbvLightmap`!
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { GpuSceneBVH, GPU_SCENE_BVH_GLSL } from "./GpuSceneBVH.js";

/**
 * Assigns non-overlapping `uv1` lightmap atlas coordinates across every triangle of `meshes`
 * with safe gutter padding so `MeshStandardMaterial.lightMap` never bleeds across faces.
 */
export function packLightmapAtlasUvs(meshes, { gutter = 0.18 } = {}) {
  const meshList = Array.isArray(meshes) ? meshes : [meshes];
  let totalTris = 0;
  const targets = [];

  for (const m of meshList) {
    if (!m?.isMesh || !m.geometry) continue;
    let geo = m.geometry;
    if (geo.index) {
      geo = geo.toNonIndexed();
      m.geometry = geo;
    }
    const triCount = (geo.getAttribute("position").count / 3) | 0;
    totalTris += triCount;
    targets.push({ mesh: m, geo, triCount });
  }

  const gridSide = Math.max(1, Math.ceil(Math.sqrt(Math.ceil(totalTris / 2))));
  const cellStep = 1 / gridSide;
  const pad = cellStep * gutter;
  const inner = cellStep - 2 * pad;

  let pairCursor = 0;
  for (const { geo, triCount } of targets) {
    const uv1 = new Float32Array(triCount * 3 * 2);
    for (let t = 0; t < triCount; t++) {
      const cellIdx = (pairCursor / 2) | 0;
      const upperHalf = (pairCursor & 1) === 1;
      pairCursor++;

      const cx = cellIdx % gridSide;
      const cy = (cellIdx / gridSide) | 0;
      const u0 = cx * cellStep + pad;
      const v0 = cy * cellStep + pad;
      const o = t * 6;
      if (!upperHalf) {
        uv1[o] = u0; uv1[o + 1] = v0;
        uv1[o + 2] = u0 + inner * 0.92; uv1[o + 3] = v0;
        uv1[o + 4] = u0; uv1[o + 5] = v0 + inner * 0.92;
      } else {
        uv1[o] = u0 + inner; uv1[o + 1] = v0 + inner;
        uv1[o + 2] = u0 + inner * 0.08; uv1[o + 3] = v0 + inner;
        uv1[o + 4] = u0 + inner; uv1[o + 5] = v0 + inner * 0.08;
      }
    }
    geo.setAttribute("uv1", new THREE.BufferAttribute(uv1, 2));
  }

  return { meshCount: targets.length, totalTriangles: totalTris, gridSide };
}

const UV_GBUF_VERT = /* glsl */ `
precision highp float;
in vec3 position;
in vec3 normal;
in vec2 uv1;

uniform mat4 uModelMatrix;
uniform mat3 uNormalMatrix;

out vec3 vWorldPos;
out vec3 vWorldNormal;

void main() {
  vWorldPos = (uModelMatrix * vec4(position, 1.0)).xyz;
  vWorldNormal = normalize(uNormalMatrix * normal);
  gl_Position = vec4(uv1 * 2.0 - 1.0, 0.0, 1.0);
}
`;

const UV_GBUF_FRAG = /* glsl */ `
precision highp float;
in vec3 vWorldPos;
in vec3 vWorldNormal;

layout(location = 0) out vec4 outPosValid;
layout(location = 1) out vec4 outNormal;

void main() {
  outPosValid = vec4(vWorldPos, 1.0);
  outNormal = vec4(normalize(vWorldNormal), 1.0);
}
`;

const DILATE_VERT = /* glsl */ `
precision highp float;
in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const DILATE_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D uPosTex;
uniform sampler2D uNrmTex;
uniform vec2 uRes;

layout(location = 0) out vec4 outPosValid;
layout(location = 1) out vec4 outNormal;

void main() {
  ivec2 resI = ivec2(uRes);
  ivec2 ip = clamp(ivec2(vUv * uRes), ivec2(0), resI - 1);
  vec4 p = texelFetch(uPosTex, ip, 0);
  if (p.w > 0.5) {
    outPosValid = p;
    outNormal = texelFetch(uNrmTex, ip, 0);
    return;
  }
  for (int r = 1; r <= 2; r++) {
    for (int dy = -r; dy <= r; dy++) {
      for (int dx = -r; dx <= r; dx++) {
        ivec2 nb = clamp(ip + ivec2(dx, dy), ivec2(0), resI - 1);
        vec4 np = texelFetch(uPosTex, nb, 0);
        if (np.w > 0.5) {
          outPosValid = np;
          outNormal = texelFetch(uNrmTex, nb, 0);
          return;
        }
      }
    }
  }
  outPosValid = vec4(0.0);
  outNormal = vec4(0.0, 1.0, 0.0, 0.0);
}
`;

const BAKE_MC_FRAG = /* glsl */ `
precision highp float;
precision highp int;

in vec2 vUv;

${GPU_SCENE_BVH_GLSL}

uniform sampler2D uPosTex;
uniform sampler2D uNrmTex;
uniform sampler2D uPrevSun;
uniform sampler2D uPrevSky;
uniform sampler2D uPrevLocal;
uniform vec2 uRes;
uniform int uSampleIndex;
uniform vec3 uSunDir;
uniform vec3 uSunRadiance;
uniform float uSunAngularRadius;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec4 uPointPosRange[4];
uniform vec4 uPointColorCount[4];

layout(location = 0) out vec4 outSun;
layout(location = 1) out vec4 outSky;
layout(location = 2) out vec4 outLocal;

uint pcgHash(uint v) {
  uint state = v * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

vec2 rand2(inout uint seed) {
  seed = pcgHash(seed);
  float u1 = float(seed) / 4294967296.0;
  seed = pcgHash(seed);
  float u2 = float(seed) / 4294967296.0;
  return vec2(u1, u2);
}

void buildOrthonormalBasis(vec3 n, out vec3 t, out vec3 b) {
  if (n.z < -0.99999) {
    t = vec3(0.0, -1.0, 0.0);
    b = vec3(-1.0, 0.0, 0.0);
  } else {
    float a = 1.0 / (1.0 + n.z);
    float d = -n.x * n.y * a;
    t = vec3(1.0 - n.x * n.x * a, d, -n.x);
    b = vec3(d, 1.0 - n.y * n.y * a, -n.y);
  }
}

vec3 sampleCosineHemisphere(vec2 xi, vec3 n) {
  float phi = 6.28318530718 * xi.x;
  float cosTheta = sqrt(max(0.0, 1.0 - xi.y));
  float sinTheta = sqrt(xi.y);
  vec3 t, b;
  buildOrthonormalBasis(n, t, b);
  return normalize(t * (cos(phi) * sinTheta) + b * (sin(phi) * sinTheta) + n * cosTheta);
}

vec3 evalSky(vec3 dir) {
  float up = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  return mix(uSkyHorizon, uSkyZenith, pow(up, 0.85));
}

vec3 directPointLights(vec3 p, vec3 n) {
  vec3 acc = vec3(0.0);
  int count = int(uPointColorCount[0].w + 0.5);
  for (int i = 0; i < 4; i++) {
    if (i >= count) break;
    vec3 toL = uPointPosRange[i].xyz - p;
    float dist = length(toL);
    float range = max(0.1, uPointPosRange[i].w);
    if (dist > range || dist < 1e-4) continue;
    vec3 L = toL / dist;
    float ndl = max(0.0, dot(n, L));
    if (ndl <= 0.0) continue;
    if (!sceneOccluded(p + n * 2e-3, L, dist - 3e-3)) {
      float att = pow(clamp(1.0 - dist / range, 0.0, 1.0), 2.0) / max(0.25, dist * dist);
      acc += uPointColorCount[i].rgb * (ndl * att);
    }
  }
  return acc;
}

void main() {
  ivec2 resI = ivec2(uRes);
  ivec2 ip = clamp(ivec2(vUv * uRes), ivec2(0), resI - 1);
  vec4 posVal = texelFetch(uPosTex, ip, 0);
  if (posVal.w < 0.5) {
    outSun = vec4(0.0);
    outSky = vec4(0.0);
    outLocal = vec4(0.0);
    return;
  }

  vec3 P = posVal.xyz;
  vec3 N = normalize(texelFetch(uNrmTex, ip, 0).xyz);
  uint seed = uint(ip.y * resI.x + ip.x) * 1973u + uint(uSampleIndex + 1) * 9277u + 89173u;

  // Group 0: Direct Sun Soft-Shadow + 1-Bounce Sun Indirect Radiosity
  vec3 sunIrr = vec3(0.0);
  vec2 sunXi = rand2(seed);
  vec3 tS, bS;
  buildOrthonormalBasis(uSunDir, tS, bS);
  float rDisk = uSunAngularRadius * sqrt(sunXi.x);
  float aDisk = 6.2831853 * sunXi.y;
  vec3 sunRay = normalize(uSunDir + (tS * cos(aDisk) + bS * sin(aDisk)) * rDisk);
  float nds = max(0.0, dot(N, sunRay));
  if (nds > 0.0 && !sceneOccluded(P + N * 2.5e-3, sunRay, 1e4)) {
    sunIrr += uSunRadiance * nds;
  }

  // Group 1 & Bounce Ray: Cosine-weighted hemisphere ray (pdf = cosTheta / pi cancels cosTheta -> pi * Li!)
  vec3 skyIrr = vec3(0.0);
  vec3 localIrr = directPointLights(P, N);
  vec3 bounceDir = sampleCosineHemisphere(rand2(seed), N);
  SceneHit hit;
  if (sceneTrace(P + N * 2.5e-3, bounceDir, hit)) {
    // 1-bounce diffuse radiosity from hit surface!
    localIrr += hit.emissive * 3.14159265;
    float hitNds = max(0.0, dot(hit.normal, uSunDir));
    if (hitNds > 0.0 && !sceneOccluded(hit.position + hit.normal * 2.5e-3, uSunDir, 1e4)) {
      sunIrr += hit.albedo * uSunRadiance * hitNds;
    }
    skyIrr += hit.albedo * evalSky(hit.normal) * 0.65;
    localIrr += hit.albedo * directPointLights(hit.position, hit.normal);
  } else {
    skyIrr += evalSky(bounceDir) * 3.14159265;
  }

  float blend = 1.0 / float(uSampleIndex + 1);
  vec3 prevSun = uSampleIndex == 0 ? vec3(0.0) : texelFetch(uPrevSun, ip, 0).rgb;
  vec3 prevSky = uSampleIndex == 0 ? vec3(0.0) : texelFetch(uPrevSky, ip, 0).rgb;
  vec3 prevLoc = uSampleIndex == 0 ? vec3(0.0) : texelFetch(uPrevLocal, ip, 0).rgb;

  outSun = vec4(mix(prevSun, sunIrr, blend), 1.0);
  outSky = vec4(mix(prevSky, skyIrr, blend), 1.0);
  outLocal = vec4(mix(prevLoc, localIrr, blend), 1.0);
}
`;

export class WebglLightmapBaker {
  constructor(renderer, { resolution = 64 } = {}) {
    this.renderer = renderer;
    this.resolution = resolution;
    this.bvh = new GpuSceneBVH();
    const gl = renderer?.getContext?.();
    this.hasFloatLinear = !!(gl && gl.getExtension("OES_texture_float_linear"));

    const makeMrt = (count) =>
      new THREE.WebGLRenderTarget(resolution, resolution, {
        count,
        type: THREE.FloatType,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: false,
      });

    this.gbufRaw = makeMrt(2);
    this.gbufDilated = makeMrt(2);
    this.accTargets = [makeMrt(3), makeMrt(3)];
    this.cur = 0;

    this.uvGbufMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: UV_GBUF_VERT,
      fragmentShader: UV_GBUF_FRAG,
      uniforms: {
        uModelMatrix: { value: new THREE.Matrix4() },
        uNormalMatrix: { value: new THREE.Matrix3() },
      },
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });

    this.dilateMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: DILATE_VERT,
      fragmentShader: DILATE_FRAG,
      uniforms: {
        uPosTex: { value: null },
        uNrmTex: { value: null },
        uRes: { value: new THREE.Vector2(resolution, resolution) },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.bakeMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: `
        out vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: BAKE_MC_FRAG,
      uniforms: {
        ...this.bvh.uniforms,
        uPosTex: { value: null },
        uNrmTex: { value: null },
        uPrevSun: { value: null },
        uPrevSky: { value: null },
        uPrevLocal: { value: null },
        uRes: { value: new THREE.Vector2(resolution, resolution) },
        uSampleIndex: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.55, 0.78, 0.3).normalize() },
        uSunRadiance: { value: new THREE.Vector3(3.2, 2.9, 2.4) },
        uSunAngularRadius: { value: 0.035 },
        uSkyZenith: { value: new THREE.Vector3(0.28, 0.44, 0.78) },
        uSkyHorizon: { value: new THREE.Vector3(0.45, 0.42, 0.38) },
        uPointPosRange: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
        uPointColorCount: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.quad = new FullScreenQuad(this.dilateMat);
    this._uvScene = new THREE.Scene();
    this._uvCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  bake(sceneRoot, {
    samples = 24,
    autoUnwrapUv1 = true,
    sunDirection = [0.55, 0.78, 0.3],
    sunRadiance = [3.2, 2.9, 2.4],
    skyZenith = [0.28, 0.44, 0.78],
    skyHorizon = [0.45, 0.42, 0.38],
    pointLights = [],
  } = {}) {
    const r = this.renderer;
    const res = this.resolution;
    sceneRoot.updateMatrixWorld(true);

    const meshes = [];
    sceneRoot.traverse((o) => {
      if (o.isMesh && o.geometry) meshes.push(o);
    });
    if (autoUnwrapUv1) {
      const missingUv1 = meshes.filter((m) => !m.geometry.getAttribute("uv1"));
      if (missingUv1.length > 0) packLightmapAtlasUvs(missingUv1);
    }

    // 1. Build hardware texture BVH over sceneRoot
    this.bvh.build(sceneRoot);

    // 2. Rasterize UV1 world-position + normal G-buffer
    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;
    r.autoClear = false;
    r.setRenderTarget(this.gbufRaw);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);

    for (const m of meshes) {
      if (!m.geometry.getAttribute("uv1")) continue;
      const proxy = new THREE.Mesh(m.geometry, this.uvGbufMat);
      proxy.frustumCulled = false;
      this.uvGbufMat.uniforms.uModelMatrix.value.copy(m.matrixWorld);
      this.uvGbufMat.uniforms.uNormalMatrix.value.getNormalMatrix(m.matrixWorld);
      this._uvScene.add(proxy);
      r.render(this._uvScene, this._uvCam);
      this._uvScene.remove(proxy);
    }

    // 3. Gutter seam dilation
    this.dilateMat.uniforms.uPosTex.value = this.gbufRaw.textures[0];
    this.dilateMat.uniforms.uNrmTex.value = this.gbufRaw.textures[1];
    this.quad.material = this.dilateMat;
    r.setRenderTarget(this.gbufDilated);
    r.clear(true, false, false);
    this.quad.render(r);

    // 4. Progressive Monte Carlo Hemisphere + Sun + Local Bounce Baking
    const u = this.bakeMat.uniforms;
    u.uPosTex.value = this.gbufDilated.textures[0];
    u.uNrmTex.value = this.gbufDilated.textures[1];
    u.uSunDir.value.set(...sunDirection).normalize();
    u.uSunRadiance.value.set(...sunRadiance);
    u.uSkyZenith.value.set(...skyZenith);
    u.uSkyHorizon.value.set(...skyHorizon);

    const pCount = Math.min(4, pointLights.length);
    for (let i = 0; i < 4; i++) {
      const pl = pointLights[i];
      if (pl) {
        u.uPointPosRange.value[i].set(pl.position[0], pl.position[1], pl.position[2], pl.distance ?? 12);
        u.uPointColorCount.value[i].set(pl.color[0], pl.color[1], pl.color[2], pCount);
      } else {
        u.uPointColorCount.value[i].set(0, 0, 0, pCount);
      }
    }

    this.quad.material = this.bakeMat;
    this.cur = 0;
    for (let s = 0; s < samples; s++) {
      const prev = this.accTargets[this.cur];
      const next = this.accTargets[1 - this.cur];
      u.uPrevSun.value = prev.textures[0];
      u.uPrevSky.value = prev.textures[1];
      u.uPrevLocal.value = prev.textures[2];
      u.uSampleIndex.value = s;
      r.setRenderTarget(next);
      this.quad.render(r);
      this.cur = 1 - this.cur;
    }

    // Read back all 3 HDR light-group maps (`RGBA32F` -> `RGB Float32Array` for `encodeParametricRgbvLightmap`)
    const gl = r.getContext();
    const finalRt = this.accTargets[this.cur];
    const finalFbo = r.properties.get(finalRt).__webglFramebuffer;
    if (finalFbo) gl.bindFramebuffer(gl.FRAMEBUFFER, finalFbo);
    const readAttachmentRgb = (attachmentIndex) => {
      const rgba = new Float32Array(res * res * 4);
      gl.readBuffer(gl.COLOR_ATTACHMENT0 + attachmentIndex);
      gl.readPixels(0, 0, res, res, gl.RGBA, gl.FLOAT, rgba);
      const rgb = new Float32Array(res * res * 3);
      for (let i = 0; i < res * res; i++) {
        rgb[i * 3] = rgba[i * 4];
        rgb[i * 3 + 1] = rgba[i * 4 + 1];
        rgb[i * 3 + 2] = rgba[i * 4 + 2];
      }
      return { rgba, rgb };
    };

    const gSun = readAttachmentRgb(0);
    const gSky = readAttachmentRgb(1);
    const gLocal = readAttachmentRgb(2);
    if (finalFbo) gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    r.resetState();

    r.setRenderTarget(prevTarget);
    r.autoClear = prevAutoClear;

    // Combined HDR DataTexture ready to plug directly into `material.lightMap`!
    const combinedRgba = new Float32Array(res * res * 4);
    for (let i = 0; i < res * res; i++) {
      const o4 = i * 4, o3 = i * 3;
      combinedRgba[o4]     = gSun.rgb[o3]     + gSky.rgb[o3]     + gLocal.rgb[o3];
      combinedRgba[o4 + 1] = gSun.rgb[o3 + 1] + gSky.rgb[o3 + 1] + gLocal.rgb[o3 + 1];
      combinedRgba[o4 + 2] = gSun.rgb[o3 + 2] + gSky.rgb[o3 + 2] + gLocal.rgb[o3 + 2];
      combinedRgba[o4 + 3] = 1.0;
    }
    const filterMode = this.hasFloatLinear ? THREE.LinearFilter : THREE.NearestFilter;
    const lightMapTexture = new THREE.DataTexture(combinedRgba, res, res, THREE.RGBAFormat, THREE.FloatType);
    lightMapTexture.minFilter = filterMode;
    lightMapTexture.magFilter = filterMode;
    lightMapTexture.channel = 1; // Three.js r151+ `uv1` channel!
    lightMapTexture.needsUpdate = true;

    return {
      resolution: res,
      samples,
      sunGroupRgb: gSun.rgb,
      skyGroupRgb: gSky.rgb,
      localGroupRgb: gLocal.rgb,
      lightGroupMaps: [gSun.rgb, gSky.rgb, gLocal.rgb],
      combinedHdrRgba: combinedRgba,
      lightMapTexture,
    };
  }

  applyToScene(sceneRoot, bakedResult, { intensity = 1.0 } = {}) {
    sceneRoot.traverse((m) => {
      if (!m?.isMesh || !m.material) return;
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
        mat.lightMap = bakedResult.lightMapTexture;
        mat.lightMapIntensity = intensity;
        mat.needsUpdate = true;
      }
    });
  }

  dispose() {
    this.gbufRaw.dispose();
    this.gbufDilated.dispose();
    this.accTargets[0].dispose();
    this.accTargets[1].dispose();
    this.uvGbufMat.dispose();
    this.dilateMat.dispose();
    this.bakeMat.dispose();
    this.quad.dispose();
    this.bvh.dispose();
  }
}
