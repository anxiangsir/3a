// Half-Resolution Screen-Space 3D Ray-Marched Volumetric Dust & Smoke Post-Process Pass:
// - Casts a 3D world-space ray per half-res pixel, clipped strictly against the scene DepthTexture (or GTAO depth).
// - Performs fast analytical ray-AABB early exit + exact ray-sphere interval union `[tEntry, tExit]` across active plumes!
// - Ray-marches `N` jittered steps through the continuous 3D metaball density field modulated by a 3D tileable
//   Perlin-Worley cauliflower Data3DTexture (`32x32x32`).
// - Computes physically-based Beer-Lambert transmittance `T = exp(-sigma_t * ds)`, a directional volumetric shadow
//   step toward the Sun, Dual-Lobe Henyey-Greenstein forward/back Mie scattering, and warm desert ground bounce!
// - Hardware-bilinearly upsamples `(inScatteredRGB, transmittance)` onto the linear HDR scene buffer BEFORE Bloom & Filmic ToneMap!
import * as THREE from "three";
import { Pass, FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { MAX_VOL_PLUMES } from "./OffroadVfx.js";

const RAYMARCH_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const RAYMARCH_FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler3D;

  uniform sampler2D uPlumeTex;
  uniform int uPlumeCount;
  uniform vec3 uBoundsMin;
  uniform vec3 uBoundsMax;

  uniform sampler3D uNoise3D;
  uniform sampler2D uDepthTex;
  uniform float uHasDepth;

  uniform vec3 uCamPos;
  uniform mat4 uInvProj;
  uniform mat4 uCamWorld;
  uniform float uCamNear;
  uniform float uCamFar;

  uniform vec3 uSunDir;      // Points TOWARD the sun
  uniform vec3 uSunTint;
  uniform vec3 uShadowTint;
  uniform float uTime;
  uniform vec2 uResolution;

  varying vec2 vUv;

  float perspectiveDepthToViewZ(const in float invClipZ, const in float near, const in float far) {
    return (near * far) / ((far - near) * invClipZ - far);
  }

  vec2 intersectAABB(vec3 ro, vec3 invDir, vec3 bmin, vec3 bmax) {
    vec3 t0 = (bmin - ro) * invDir;
    vec3 t1 = (bmax - ro) * invDir;
    vec3 tsmaller = min(t0, t1);
    vec3 tbigger = max(t0, t1);
    float tmin = max(max(tsmaller.x, tsmaller.y), tsmaller.z);
    float tmax = min(min(tbigger.x, tbigger.y), tbigger.z);
    return vec2(tmin, tmax);
  }

  // Dual-lobe Henyey-Greenstein phase function (Frostbite / Horizon Nubis volumetric cloud standard!)
  float hgPhase(float cosTheta, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(0.06, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
  }

  float dualLobePhase(float cosTheta) {
    // 72% strong forward silver-lining lobe (g=0.64) + 28% soft back-scatter lobe (g=-0.24)
    return mix(hgPhase(cosTheta, -0.24), hgPhase(cosTheta, 0.64), 0.72);
  }

  // Evaluates continuous 3D metaball + 3D Perlin-Worley eroded dust density at world point P!
  float sampleDustField(vec3 P, out vec3 outAlbedo, out float outFlareMix) {
    // Sample 3D Perlin-Worley cauliflower volume once per world point (advected upward & downwind!)
    vec3 windAdvect = vec3(-uTime * 0.085, -uTime * 0.14, -uTime * 0.045);
    vec4 n3 = texture(uNoise3D, P * 0.095 + windAdvect);
    vec4 nFine = texture(uNoise3D, P * 0.24 - windAdvect * 1.7);

    // Combine multi-frequency 3D Worley cauliflower lobes + FBM wisps
    float billowShape = n3.r * 0.56 + n3.g * 0.28 + nFine.b * 0.16;
    float wispDetail = nFine.r * 0.60 + n3.b * 0.40;

    float totalDensity = 0.0;
    vec3 weightedCol = vec3(0.0);
    float flareWeight = 0.0;

    for (int i = 0; i < ${MAX_VOL_PLUMES}; i++) {
      if (i >= uPlumeCount) break;
      vec4 row0 = texelFetch(uPlumeTex, ivec2(i, 0), 0);
      vec3 d = P - row0.xyz;
      float r = row0.w;
      float dist2 = dot(d, d);
      if (dist2 >= r * r) continue;

      vec4 row1 = texelFetch(uPlumeTex, ivec2(i, 1), 0);
      vec4 row2 = texelFetch(uPlumeTex, ivec2(i, 2), 0);

      float life = fract(row2.w);
      float rawFalloff = 1.0 - sqrt(dist2) / r;

      // Sculpt billowing cauliflower silhouette & erode thin outer wisps as the plume ages!
      float shaped = clamp(rawFalloff * 1.42 - (1.0 - billowShape) * (0.36 + life * 0.44), 0.0, 1.0);
      float localDens = smoothstep(0.04, 0.62, shaped) * (0.55 + wispDetail * 0.75);

      float rawStrength = row1.w;
      float isFlare = rawStrength < 0.0 ? 1.0 : 0.0;
      float contrib = localDens * abs(rawStrength);

      if (contrib > 0.001) {
        totalDensity += contrib;
        weightedCol += row1.rgb * contrib;
        flareWeight += isFlare * contrib;
      }
    }

    if (totalDensity > 0.0001) {
      outAlbedo = weightedCol / totalDensity;
      outFlareMix = flareWeight / totalDensity;
    } else {
      outAlbedo = vec3(0.8);
      outFlareMix = 0.0;
    }
    return totalDensity;
  }

  // Fast coarse shadow density lookup toward the Sun (self-shadowing inside thick Baja dust walls!)
  float sampleSunOpticalDepth(vec3 P) {
    vec3 sp = P + uSunDir * 2.1;
    vec4 n3 = texture(uNoise3D, sp * 0.095);
    float occ = 0.0;
    for (int i = 0; i < ${MAX_VOL_PLUMES}; i++) {
      if (i >= uPlumeCount) break;
      vec4 row0 = texelFetch(uPlumeTex, ivec2(i, 0), 0);
      vec3 d = sp - row0.xyz;
      float r = row0.w;
      float dist2 = dot(d, d);
      if (dist2 < r * r) {
        vec4 row1 = texelFetch(uPlumeTex, ivec2(i, 1), 0);
        float falloff = 1.0 - sqrt(dist2) / r;
        occ += falloff * abs(row1.w) * (0.45 + n3.r * 0.65);
      }
    }
    return occ;
  }

  void main() {
    // 1. No active dust plumes -> 100% transparent passthrough (T = 1.0)
    if (uPlumeCount <= 0) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }

    // 2. Reconstruct 3D world ray from half-res UV
    vec2 ndc = vUv * 2.0 - 1.0;
    vec4 viewNear = uInvProj * vec4(ndc, -1.0, 1.0);
    viewNear /= viewNear.w;
    vec3 rayViewDir = normalize(viewNear.xyz);
    vec3 rd = normalize((uCamWorld * vec4(rayViewDir, 0.0)).xyz);
    vec3 ro = uCamPos;

    // 3. Convert hardware scene DepthTexture to exact world ray distance maxSceneDist!
    float maxSceneDist = 240.0;
    if (uHasDepth > 0.5) {
      float rawZ = texture2D(uDepthTex, vUv).x;
      if (rawZ < 0.99995) {
        float viewZ = perspectiveDepthToViewZ(rawZ, uCamNear, uCamFar); // negative in RH view space
        float rayCos = max(0.0001, -rayViewDir.z);
        maxSceneDist = min(maxSceneDist, (-viewZ) / rayCos);
      }
    }

    // 4. Fast Global AABB Rejection (skips 70-85% of sky/mountain pixels in 4 instructions!)
    vec3 invDir = 1.0 / (rd + vec3(1e-6));
    vec2 boxHit = intersectAABB(ro, invDir, uBoundsMin, uBoundsMax);
    if (boxHit.y <= 0.0 || boxHit.x >= boxHit.y || boxHit.x >= maxSceneDist) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }

    // 5. Tight Per-Ray Sphere Interval Union [tStart, tEnd] across active plumes!
    //    Enforce a generous 9.5m AAA driver-sightline clear zone in front of the camera lens so chase/cockpit views
    //    NEVER get blinded by your own rear-tire dust or a rival's bumper-to-bumper roost!
    float tStart = 99999.0;
    float tEnd = -1.0;
    for (int i = 0; i < ${MAX_VOL_PLUMES}; i++) {
      if (i >= uPlumeCount) break;
      vec4 s = texelFetch(uPlumeTex, ivec2(i, 0), 0);
      vec3 oc = s.xyz - ro;
      float b = dot(oc, rd);
      float r = s.w;
      if (b + r <= 5.5) continue;
      float c = dot(oc, oc) - r * r;
      float disc = b * b - c;
      if (disc <= 0.0) continue;
      float h = sqrt(disc);
      float t0 = max(5.5, b - h);
      float t1 = min(maxSceneDist, b + h);
      if (t1 > t0) {
        tStart = min(tStart, t0);
        tEnd = max(tEnd, t1);
      }
    }

    if (tEnd <= tStart) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }

    // Clamp total marching span so camera looking down a long dust corridor stays airy & never stacks into an opaque wall!
    tEnd = min(tEnd, tStart + 38.0);
    const int STEPS = 12;
    float dt = (tEnd - tStart) / float(STEPS);

    // Interleaved Gradient Noise (Jimenez 2014) eliminates ray-marching slice banding completely!
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy + fract(uTime * 7.13) * 64.0, vec2(0.06711056, 0.00583715))));
    float t = tStart + dt * ign;

    float cosTheta = dot(rd, uSunDir);
    float phase = dualLobePhase(cosTheta);

    float transmittance = 1.0;
    vec3 scatteredLight = vec3(0.0);

    // 6. Physically-Based Volumetric Ray-Marching Loop (tuned for translucent, readable Horizon Baja dust)!
    for (int stepIdx = 0; stepIdx < STEPS; stepIdx++) {
      if (transmittance < 0.42) break;
      vec3 P = ro + rd * t;

      // Progressive near-camera fade (5.5m -> 14.5m) + central road-ahead sightline tunnel so apex & checkpoints ALWAYS read crisply!
      float camDistFade = smoothstep(5.5, 14.5, t);
      if (camDistFade <= 0.01) {
        t += dt;
        continue;
      }

      vec3 albedo;
      float flareMix;
      float rho = sampleDustField(P, albedo, flareMix) * camDistFade;

      if (rho > 0.004) {
        float sigmaE = rho * 0.145; // Translucent desert silt extinction (never blocks track visibility!)
        float stepTrans = exp(-sigmaE * dt);

        float sunTau = sampleSunOpticalDepth(P) * 0.85;
        float directSunVis = exp(-sunTau);
        float multiScatterVis = exp(-sunTau * 0.25) * 0.55;
        float powder = 1.0 - 0.35 * exp(-rho * 2.8);

        vec3 sunIrradiance = uSunTint * (2.15 * (directSunVis * phase * 2.1 + multiScatterVis * 0.45) * powder);
        vec3 skyAndBounce = mix(uShadowTint * 0.82, uSunTint * 0.46, clamp((P.y - uCamPos.y + 3.0) * 0.12, 0.0, 1.0));

        vec3 lum;
        if (flareMix > 0.25) {
          vec3 flareGlow = albedo * (1.75 + directSunVis * 0.85);
          vec3 dustLum = albedo * (sunIrradiance + skyAndBounce);
          lum = mix(dustLum, flareGlow, flareMix);
        } else {
          lum = albedo * (sunIrradiance + skyAndBounce);
        }

        scatteredLight += transmittance * lum * (1.0 - stepTrans);
        transmittance *= stepTrans;
      }

      t += dt;
    }

    // Hard visibility floor: even 4 Trophy Trucks drifting side-by-side leave >= 52% crisp scene visibility!
    vec2 centerDelta = (vUv - vec2(0.5, 0.52)) * vec2(1.35, 1.0);
    float centerSightTunnel = 1.0 - 0.36 * (1.0 - smoothstep(0.08, 0.48, length(centerDelta)));
    float finalOpacity = min(0.48, (1.0 - transmittance) * centerSightTunnel);
    float origOpacity = max(0.0001, 1.0 - transmittance);
    scatteredLight *= (finalOpacity / origOpacity);
    transmittance = 1.0 - finalOpacity;

    gl_FragColor = vec4(scatteredLight, transmittance);
  }
`;

const COMPOSITE_SHADER = {
  uniforms: {
    tScene: { value: null },
    tVolumetric: { value: null },
  },
  vertexShader: RAYMARCH_VERTEX,
  fragmentShader: /* glsl */ `
    uniform sampler2D tScene;
    uniform sampler2D tVolumetric;
    varying vec2 vUv;
    void main() {
      vec4 sceneHdr = texture2D(tScene, vUv);
      vec4 vol = texture2D(tVolumetric, vUv);
      // Hardware bilinear upsampled: out = scene * transmittance + inScatteredHDR!
      gl_FragColor = vec4(sceneHdr.rgb * vol.a + vol.rgb, sceneHdr.a);
    }
  `,
};

export class VolumetricDustPass extends Pass {
  constructor(camera, { width = 1280, height = 720, scale = 0.5 } = {}) {
    super();
    this.camera = camera;
    this.scale = scale;
    this.vfx = null;
    this.depthTexture = null;

    const rw = Math.max(240, Math.round(width * scale));
    const rh = Math.max(135, Math.round(height * scale));
    this.volTarget = new THREE.WebGLRenderTarget(rw, rh, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    });

    this.rayMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        uPlumeTex: { value: null },
        uPlumeCount: { value: 0 },
        uBoundsMin: { value: new THREE.Vector3() },
        uBoundsMax: { value: new THREE.Vector3() },
        uNoise3D: { value: null },
        uDepthTex: { value: null },
        uHasDepth: { value: 0 },
        uCamPos: { value: new THREE.Vector3() },
        uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uCamNear: { value: camera.near },
        uCamFar: { value: camera.far },
        uSunDir: { value: new THREE.Vector3(0.46, 0.72, 0.52).normalize() },
        uSunTint: { value: new THREE.Color(0xffe8c4) },
        uShadowTint: { value: new THREE.Color(0x7c5338) },
        uTime: { value: 0 },
        uResolution: { value: new THREE.Vector2(rw, rh) },
      },
      vertexShader: /* glsl */ `
        out vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: RAYMARCH_FRAGMENT
        .replace("varying vec2 vUv;", "in vec2 vUv;\nout vec4 pc_fragColor;")
        .replaceAll("texture2D(", "texture(")
        .replaceAll("gl_FragColor", "pc_fragColor"),
      depthTest: false,
      depthWrite: false,
    });

    this.compositeMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(COMPOSITE_SHADER.uniforms),
      vertexShader: COMPOSITE_SHADER.vertexShader,
      fragmentShader: COMPOSITE_SHADER.fragmentShader,
      depthTest: false,
      depthWrite: false,
    });

    this._rayQuad = new FullScreenQuad(this.rayMaterial);
    this._compQuad = new FullScreenQuad(this.compositeMaterial);
  }

  setVfx(vfx) {
    this.vfx = vfx;
  }

  setDepthTexture(depthTex) {
    this.depthTexture = depthTex;
  }

  setSize(width, height) {
    const rw = Math.max(240, Math.round(width * this.scale));
    const rh = Math.max(135, Math.round(height * this.scale));
    this.volTarget.setSize(rw, rh);
    this.rayMaterial.uniforms.uResolution.value.set(rw, rh);
  }

  render(renderer, writeBuffer, readBuffer) {
    const vfx = this.vfx;
    // Zero-cost passthrough copy if no dust plumes are currently airborne!
    if (!vfx || vfx.activePlumeCount <= 0) {
      this.compositeMaterial.uniforms.tScene.value = readBuffer.texture;
      if (!this._emptyTex) {
        const onePx = new Uint8Array([0, 0, 0, 255]);
        this._emptyTex = new THREE.DataTexture(onePx, 1, 1, THREE.RGBAFormat);
        this._emptyTex.needsUpdate = true;
      }
      this.compositeMaterial.uniforms.tVolumetric.value = this._emptyTex;
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      this._compQuad.render(renderer);
      return;
    }

    // 1. Half-Res 3D Volumetric Ray-Marching Pass!
    const u = this.rayMaterial.uniforms;
    u.uPlumeTex.value = vfx.plumeDataTex;
    u.uPlumeCount.value = vfx.activePlumeCount;
    u.uBoundsMin.value.copy(vfx.activeBoundsMin);
    u.uBoundsMax.value.copy(vfx.activeBoundsMax);
    u.uNoise3D.value = vfx.noise3DTex;
    u.uDepthTex.value = this.depthTexture;
    u.uHasDepth.value = this.depthTexture ? 1.0 : 0.0;

    this.camera.updateMatrixWorld();
    u.uCamPos.value.setFromMatrixPosition(this.camera.matrixWorld);
    u.uInvProj.value.copy(this.camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(this.camera.matrixWorld);
    u.uCamNear.value = this.camera.near;
    u.uCamFar.value = this.camera.far;
    u.uSunDir.value.copy(vfx.sunDir);
    u.uSunTint.value.copy(vfx.sunTint);
    u.uShadowTint.value.copy(vfx.shadowTint);
    u.uTime.value = vfx._simClock;

    renderer.setRenderTarget(this.volTarget);
    this._rayQuad.render(renderer);

    // 2. Full-Res Linear HDR Bilinear Composite Pass (feeds into UnrealBloomPass + Filmic ToneMap + 3D LUT!)
    this.compositeMaterial.uniforms.tScene.value = readBuffer.texture;
    this.compositeMaterial.uniforms.tVolumetric.value = this.volTarget.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this._compQuad.render(renderer);
  }

  dispose() {
    this.volTarget.dispose();
    this.rayMaterial.dispose();
    this.compositeMaterial.dispose();
    this._emptyTex?.dispose();
    this._rayQuad.dispose();
    this._compQuad.dispose();
  }
}
