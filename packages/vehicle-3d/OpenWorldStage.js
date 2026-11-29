// Authentic Forza Horizon 5 WebGL Post-Processing Stage:
// - 8K Equirectangular Mexico HDR Skybox + PMREM IBL reflections
// - Real Directional Shadows (always active)
// - HalfFloat HDR EffectComposer pipeline:
//   1. RenderPass (linear HDR scene)
//   2. GTAOPass (Ground-Truth Ambient Occlusion — grounds roll-cages, wheel wells, tents, towers & boulders!)
//   3. UnrealBloomPass (bloomCutoff from TimeOfDay.xml)
//   4. ForzaTech Filmic Tone Mapping (exact Hable parameters from media/TimeOfDay/TimeOfDay.xml)
//      + Official colourgrades.zip 32x32x32 3D LUT + TimeOfDay.xml motionBlurAmount + lightrays sun glare!
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { VolumetricDustPass } from "./VolumetricDustPass.js";
import { bakeGradientSkyTexture } from "../action-3d/PostProcessStack.js";

function makeSunHaloTexture() {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(128, 128, 4, 128, 128, 124);
  g.addColorStop(0.0, "rgba(255, 255, 245, 1.0)");
  g.addColorStop(0.12, "rgba(255, 244, 210, 0.85)");
  g.addColorStop(0.32, "rgba(255, 198, 130, 0.34)");
  g.addColorStop(0.65, "rgba(255, 150, 75, 0.08)");
  g.addColorStop(1.0, "rgba(255, 120, 40, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const Fh5CinematicShader = {
  uniforms: {
    tDiffuse: { value: null },
    uLutTex: { value: null },
    uHasLut: { value: 0.0 },
    uLutStrength: { value: 0.32 },
    uExposure: { value: 1.04 },
    uMotionBlur: { value: 0.0 },
    uChromatic: { value: 0.0 },
    uSpeedLines: { value: 0.0 },
    uRewind: { value: 0.0 },
    uRainLens: { value: 0.0 },
    uSandHaze: { value: 0.0 },
    uTime: { value: 0.0 },
    uVignettePower: { value: 0.18 },
    uSunScreenPos: { value: new THREE.Vector2(0.5, 0.85) },
    uSunVisibility: { value: 0.0 },
    uSunColor: { value: new THREE.Color(0xffc98a) },
    // Authentic media/TimeOfDay/TimeOfDay.xml <filmicTone> parameters!
    uShoulder: { value: 0.90 },
    uLinearStr: { value: 0.038 },
    uLinearAng: { value: 0.634 },
    uToeStr: { value: 0.22 },
    uToeNum: { value: 0.003 },
    uToeDen: { value: 0.107 },
    uWhitePt: { value: 1.0 },
    uFilmicExposure: { value: 0.31 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D uLutTex;
    uniform float uHasLut;
    uniform float uLutStrength;
    uniform float uExposure;
    uniform float uMotionBlur;
    uniform float uChromatic;
    uniform float uSpeedLines;
    uniform float uRewind;
    uniform float uRainLens;
    uniform float uSandHaze;
    uniform float uTime;
    uniform float uVignettePower;
    uniform vec2 uSunScreenPos;
    uniform float uSunVisibility;
    uniform vec3 uSunColor;
    uniform float uShoulder;
    uniform float uLinearStr;
    uniform float uLinearAng;
    uniform float uToeStr;
    uniform float uToeNum;
    uniform float uToeDen;
    uniform float uWhitePt;
    uniform float uFilmicExposure;
    varying vec2 vUv;

    vec3 fh5FilmicCurve(vec3 x) {
      float A = uShoulder;
      float B = uLinearStr;
      float C = uLinearAng;
      float D = uToeStr;
      float E = uToeNum;
      float F = uToeDen;
      return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
    }

    vec3 fh5FilmicTonemap(vec3 hdr) {
      vec3 num = fh5FilmicCurve(hdr);
      vec3 den = fh5FilmicCurve(vec3(uWhitePt));
      return clamp(num / max(den, vec3(0.001)), 0.0, 1.0);
    }

    vec3 linearToSRGB(vec3 c) {
      vec3 lo = c * 12.92;
      vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
      return mix(lo, hi, step(vec3(0.0031308), c));
    }

    vec3 sampleLut3D(sampler2D lut, vec3 rgb) {
      const float N = 32.0;
      vec3 c = clamp(rgb, 0.0, 1.0) * (N - 1.0);
      float z0 = floor(c.b);
      float z1 = min(N - 1.0, z0 + 1.0);
      float zf = c.b - z0;
      float u0 = (z0 * N + c.r + 0.5) / (N * N);
      float u1 = (z1 * N + c.r + 0.5) / (N * N);
      float v = 1.0 - (c.g + 0.5) / N;
      vec3 s0 = texture2D(lut, vec2(u0, v)).rgb;
      vec3 s1 = texture2D(lut, vec2(u1, v)).rgb;
      return mix(s0, s1, zf);
    }

    void main() {
      vec2 sampleUv = vUv;
      vec2 center = vec2(0.5, 0.46);

      // 1. Windshield / Camera Lens Rain Droplet Refraction & Rolling Streaks!
      float rainDropSpec = 0.0;
      if (uRainLens > 0.01) {
        vec2 aspectUv = vec2(sampleUv.x * 1.77, sampleUv.y);
        for (int k = 0; k < 2; k++) {
          float scale = k == 0 ? 11.0 : 21.0;
          vec2 st = aspectUv * scale;
          st.y += uTime * (k == 0 ? 0.55 : 0.85);
          vec2 id = floor(st);
          float h = fract(sin(dot(id, vec2(127.1, 311.7))) * 43758.5453);
          if (h > 0.42) {
            vec2 gv = fract(st) - 0.5;
            float slide = sin(uTime * (1.8 + h * 2.2) + h * 6.28) * 0.18;
            vec2 dropPos = vec2((h - 0.5) * 0.45, slide);
            vec2 dv = (gv - dropPos) * vec2(1.0, 0.72);
            float d = length(dv);
            float mask = smoothstep(0.22, 0.04, d);
            sampleUv += dv * mask * 0.055 * uRainLens;
            rainDropSpec += smoothstep(0.09, 0.01, d) * uRainLens * 0.35;
          }
        }
      }

      // 2. Horizon Rewind Tape-Scrubbed Wave Distortion!
      if (uRewind > 0.01) {
        float tearBand = smoothstep(0.92, 0.995, sin(sampleUv.y * 14.0 - uTime * 16.0));
        float jitter = sin(sampleUv.y * 180.0 + uTime * 48.0) * 0.0028 + tearBand * 0.014 * sin(uTime * 37.0);
        sampleUv.x = clamp(sampleUv.x + jitter * uRewind, 0.002, 0.998);
      }

      vec2 dir = sampleUv - center;
      float edgeDist = length(dir * vec2(1.15, 1.0));

      vec3 hdr;
      if (uMotionBlur > 0.001) {
        float edgeMask = smoothstep(0.16, 0.85, edgeDist);
        vec2 stepUv = dir * (uMotionBlur * 0.022 * edgeMask);
        hdr = texture2D(tDiffuse, sampleUv).rgb * 0.34;
        hdr += texture2D(tDiffuse, sampleUv - stepUv * 0.45).rgb * 0.26;
        hdr += texture2D(tDiffuse, sampleUv - stepUv * 0.95).rgb * 0.22;
        hdr += texture2D(tDiffuse, sampleUv - stepUv * 1.55).rgb * 0.18;
      } else {
        hdr = texture2D(tDiffuse, sampleUv).rgb;
      }

      float totalChroma = uChromatic + uRewind * 0.0085;
      if (totalChroma > 0.0002) {
        vec2 caOff = dir * (totalChroma * edgeDist);
        hdr.r = mix(hdr.r, texture2D(tDiffuse, sampleUv + caOff).r, 0.62);
        hdr.b = mix(hdr.b, texture2D(tDiffuse, sampleUv - caOff).b, 0.62);
      }

      if (uSunVisibility > 0.01) {
        vec2 sunDiff = (sampleUv - uSunScreenPos) * vec2(1.777, 1.0);
        float sd = length(sunDiff);
        float glare = exp(-sd * 2.7) * 0.24 + exp(-sd * 9.0) * 0.18;
        hdr += uSunColor * (glare * uSunVisibility);
      }

      vec3 mapped = fh5FilmicTonemap(hdr * (uExposure * uFilmicExposure));
      vec3 srgb = linearToSRGB(mapped);

      if (uHasLut > 0.5) {
        vec3 graded = sampleLut3D(uLutTex, srgb);
        srgb = mix(srgb, graded, uLutStrength);
      }

      // 3. Desert Sandstorm swirling ochre horizon veil!
      if (uSandHaze > 0.01) {
        float swirl = 0.5 + 0.5 * sin(sampleUv.x * 5.0 - uTime * 2.8 + sin(sampleUv.y * 4.0 + uTime * 1.6));
        float lowMask = smoothstep(0.92, 0.12, sampleUv.y) * (0.45 + 0.55 * swirl);
        srgb = mix(srgb, vec3(0.84, 0.58, 0.34), clamp(lowMask * uSandHaze * 0.34, 0.0, 0.45));
      }

      // 4. Peripheral Radial Speed Lines at High Speed (>130 km/h)!
      if (uSpeedLines > 0.01) {
        float ang = atan(dir.y, dir.x);
        float rayA = sin(ang * 58.0 + floor(uTime * 24.0) * 2.1);
        float rayB = sin(ang * 97.0 - floor(uTime * 28.0) * 3.7);
        float streak = smoothstep(0.88, 0.995, rayA * 0.55 + rayB * 0.45);
        float periphMask = smoothstep(0.46, 0.92, edgeDist);
        srgb += vec3(0.95, 0.97, 1.0) * streak * periphMask * uSpeedLines * 0.26;
      }

      // 5. Specular highlight on screen raindrops
      if (rainDropSpec > 0.001) {
        srgb += vec3(0.75, 0.86, 0.98) * rainDropSpec;
      }

      // 6. Iconic Rewind Cool-Cyan Desaturated Filter + Scanlines!
      if (uRewind > 0.01) {
        float luma = dot(srgb, vec3(0.299, 0.587, 0.114));
        vec3 rwTint = mix(vec3(luma), vec3(luma * 0.78, luma * 0.95, min(1.0, luma * 1.18 + 0.06)), 0.78);
        float scan = 0.94 + 0.06 * sin(vUv.y * 540.0 + uTime * 32.0);
        srgb = mix(srgb, rwTint * scan, uRewind * 0.78);
      }

      srgb = clamp((srgb - 0.5) * 1.06 + 0.5, 0.0, 1.0);
      float vig = 1.0 - smoothstep(0.45, 1.08, edgeDist) * (uVignettePower + uRewind * 0.18);
      srgb *= vig;

      gl_FragColor = vec4(srgb, 1.0);
    }
  `,
};

const _sunNdc = new THREE.Vector3();
const _camFwd = new THREE.Vector3();

export class OpenWorldStage {
  constructor(container, {
    mobile = false,
    fov = 48.5,
    near = 0.2,
    far = 3800,
    shadowRadius = 72,
    fh5TimeOfDay = null,
  } = {}) {
    const renderer = new THREE.WebGLRenderer({
      antialias: !mobile,
      powerPreference: "high-performance",
    });
    const gl = renderer.getContext();
    const dbg = gl?.getExtension("WEBGL_debug_renderer_info");
    const gpuName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "";
    const isSoftware = /swiftshader|llvmpipe|software/i.test(gpuName);
    this.isSoftware = isSoftware;

    const w = globalThis.innerWidth || 1280;
    const h = globalThis.innerHeight || 720;
    renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, mobile || isSoftware ? 1 : 1.75));
    renderer.setSize(w, h);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = isSoftware ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    if (container) container.appendChild(renderer.domElement);

    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(fov, w / h, near, far);
    this.shadowSize = isSoftware ? 512 : (mobile ? 1024 : 2048);
    this.shadowRadius = Math.min(58, shadowRadius);
    this.sunDir = new THREE.Vector3(-0.46, -0.72, -0.52).normalize();
    this.sun = null;
    this.hemi = null;
    this.fill = null;
    this.sunHalo = null;
    this._pmrem = new THREE.PMREMGenerator(renderer);
    this._pmrem.compileEquirectangularShader();
    this._envTarget = null;
    this._skyTex = null;
    this._proceduralSkyTex = null;
    this.mobile = !!mobile;

    // Shared real-time Atmospheric Scattering uniforms (Rayleigh + Mie + Valley Height Dust)
    // consumed directly by TerrainSurface and distant mountain shaders!
    this.atmosphereUniforms = {
      uAtmSunDir: { value: new THREE.Vector3(0.46, 0.72, 0.52).normalize() }, // points TOWARD sun
      uAtmRayleighColor: { value: new THREE.Color(0x9fb8d4) },
      uAtmMieColor: { value: new THREE.Color(0xffdfa8) },
      uAtmDustColor: { value: new THREE.Color(0xd2a87e) },
      uAtmDensity: { value: 0.00052 },
      uAtmHeightFalloff: { value: 0.0095 },
      uAtmBaseHeight: { value: 68.0 },
      uAtmMieStrength: { value: 0.42 },
    };

    this._initLights();
    this._initPostProcessing(w, h, fh5TimeOfDay, mobile);

    this._onResize = () => {
      const nw = globalThis.innerWidth || 1280;
      const nh = globalThis.innerHeight || 720;
      this.camera.aspect = nw / nh;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(nw, nh);
      this.composer?.setSize(nw, nh);
      if (this.gtaoPass) {
        const gScale = this.isSoftware ? 0.5 : 0.75;
        this.gtaoPass.setSize(Math.max(320, Math.round(nw * gScale)), Math.max(180, Math.round(nh * gScale)));
      }
      this.volumetricDustPass?.setSize(nw, nh);
      this.bloomPass?.setSize(nw, nh);
    };
    if (typeof addEventListener === "function") {
      addEventListener("resize", this._onResize);
    }
  }

  get dom() {
    return this.renderer.domElement;
  }

  _initPostProcessing(w, h, tod, mobile) {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      samples: this.isSoftware ? 0 : 4,
    });
    this.composer = new EffectComposer(this.renderer, rt);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    // Real Screen-Space Ground-Truth Ambient Occlusion (GTAOPass)
    // Adds rich contact shading inside roll cages, wheel arches, under tents, towers, rocks & cacti!
    const gScale = this.isSoftware || mobile ? 0.5 : 0.75;
    const gw = Math.max(320, Math.round(w * gScale));
    const gh = Math.max(180, Math.round(h * gScale));
    this.gtaoPass = new GTAOPass(this.scene, this.camera, gw, gh);
    this.gtaoPass.output = GTAOPass.OUTPUT.Default;
    this.gtaoPass.blendIntensity = 0.78;
    this.gtaoPass.updateGtaoMaterial({
      radius: 1.35,
      distanceExponent: 1.75,
      thickness: 1.3,
      scale: 1.15,
      samples: this.isSoftware ? 8 : 12,
      distanceFallOff: 0.85,
      screenSpaceRadius: false,
    });
    this.gtaoPass.updatePdMaterial({
      lumaPhi: 10,
      depthPhi: 2.2,
      normalPhi: 3.0,
      radius: 4,
      radiusExponent: 1,
      rings: 2,
      samples: this.isSoftware ? 8 : 12,
    });
    this.gtaoPass.enabled = !mobile;
    // Exclude transparent decals/overlays/particles (DrivingLine, ground_AO, shadowDiscs, water, dust, sunHalo)
    // from GTAOPass's opaque overrideMaterial pass so transparent quads NEVER cast dark rectangular boxes!
    const origGtaoRender = this.gtaoPass.render.bind(this.gtaoPass);
    this.gtaoPass.render = (renderer, writeBuffer, readBuffer, deltaTime, maskActive) => {
      const hidden = [];
      this.scene.traverse((obj) => {
        if (!obj.visible) return;
        let skip = !!obj.userData?.noGtao || obj.isSprite;
        if (!skip && obj.isMesh) {
          const m = obj.material;
          if (Array.isArray(m)) {
            if (m.length > 0 && m.every((mm) => mm && mm.transparent)) skip = true;
          } else if (m && m.transparent && !m.alphaTest) {
            skip = true;
          }
        }
        if (skip) {
          obj.visible = false;
          hidden.push(obj);
        }
      });
      try {
        origGtaoRender(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      } finally {
        for (let i = 0; i < hidden.length; i++) hidden[i].visible = true;
      }
    };
    this.sceneDepthTexture = this.gtaoPass.depthTexture || null;
    this.composer.addPass(this.gtaoPass);

    // True 3D Ray-Marched Volumetric Dust & Smoke Pass (half-res HDR raymarching + hardware depth occlusion!)
    this.volumetricDustPass = new VolumetricDustPass(this.camera, {
      width: w,
      height: h,
      scale: this.isSoftware || mobile ? 0.40 : 0.50,
    });
    this.volumetricDustPass.setDepthTexture(this.sceneDepthTexture);
    this.composer.addPass(this.volumetricDustPass);

    const bloomCutoff = tod?.bloomCutoff ?? 1.0;
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.16, 0.45, Math.max(1.15, bloomCutoff));
    this.composer.addPass(this.bloomPass);

    this.cinematicPass = new ShaderPass(Fh5CinematicShader);
    if (tod?.filmic) {
      const f = tod.filmic;
      this.cinematicPass.uniforms.uShoulder.value = f.shoulderStrength ?? 0.90;
      this.cinematicPass.uniforms.uLinearStr.value = f.linearStrength ?? 0.038;
      this.cinematicPass.uniforms.uLinearAng.value = f.linearAngle ?? 0.634;
      this.cinematicPass.uniforms.uToeStr.value = f.toeStrength ?? 0.22;
      this.cinematicPass.uniforms.uToeNum.value = f.toeNumerator ?? 0.003;
      this.cinematicPass.uniforms.uToeDen.value = f.toeDenominator ?? 0.107;
      this.cinematicPass.uniforms.uWhitePt.value = f.white ?? 1.0;
      this.cinematicPass.uniforms.uFilmicExposure.value = f.exposure ?? 0.31;
    }
    this.composer.addPass(this.cinematicPass);
  }

  get gtaoEnabled() {
    return !!(this.gtaoPass && this.gtaoPass.enabled);
  }

  setGtaoEnabled(enabled) {
    if (this.gtaoPass) this.gtaoPass.enabled = !!enabled;
    this.volumetricDustPass?.setDepthTexture(this.gtaoEnabled ? this.sceneDepthTexture : null);
    return this.gtaoEnabled;
  }

  attachVolumetricVfx(vfx) {
    if (this.volumetricDustPass) {
      this.volumetricDustPass.setVfx(vfx);
      this.volumetricDustPass.setDepthTexture(this.gtaoEnabled ? this.sceneDepthTexture : null);
    }
  }

  _initLights() {
    this.hemi = new THREE.HemisphereLight(0x7cb8ff, 0x995830, 0.56);
    this.scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(0xfff0d4, 3.85);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(this.shadowSize, this.shadowSize);
    const r = this.shadowRadius;
    this.sun.shadow.camera.left = -r;
    this.sun.shadow.camera.right = r;
    this.sun.shadow.camera.top = r;
    this.sun.shadow.camera.bottom = -r;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 480;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    this.fill = new THREE.DirectionalLight(0x6f9fd8, 0.34);
    this.fill.position.set(80, 50, 90);
    this.scene.add(this.fill);

    const haloTex = makeSunHaloTexture();
    if (haloTex) {
      const hMat = new THREE.SpriteMaterial({
        map: haloTex,
        color: 0xffe4b8,
        transparent: true,
        opacity: 0.52,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      });
      this.sunHalo = new THREE.Sprite(hMat);
      this.sunHalo.scale.set(380, 380, 1);
      this.sunHalo.frustumCulled = false;
      this.scene.add(this.sunHalo);
    }
  }

  setLutTexture(tex, strength = 0.30) {
    if (!this.cinematicPass) return;
    if (tex) {
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.generateMipmaps = false;
      tex.colorSpace = THREE.NoColorSpace;
      tex.needsUpdate = true;
      this.cinematicPass.uniforms.uLutTex.value = tex;
      this.cinematicPass.uniforms.uHasLut.value = 1.0;
      this.cinematicPass.uniforms.uLutStrength.value = strength;
    } else {
      this.cinematicPass.uniforms.uHasLut.value = 0.0;
    }
  }

  setMotionTelemetry({ speedFactor = 0, rewindFactor = 0, dt = 0.016 } = {}) {
    if (!this.cinematicPass) return;
    const u = this.cinematicPass.uniforms;
    u.uMotionBlur.value = Math.max(0, Math.min(1, speedFactor * 0.72));
    u.uChromatic.value = speedFactor * 0.0022;
    u.uSpeedLines.value = Math.max(0, Math.min(1, (speedFactor - 0.18) / 0.82));
    u.uRewind.value = Math.max(0, Math.min(1, rewindFactor));
    u.uTime.value = (u.uTime.value + dt) % 1000.0;
  }

  setWeatherEffects({ rainLens = 0, sandHaze = 0 } = {}) {
    if (!this.cinematicPass) return;
    this.cinematicPass.uniforms.uRainLens.value = Math.max(0, Math.min(1, rainLens));
    this.cinematicPass.uniforms.uSandHaze.value = Math.max(0, Math.min(1, sandHaze));
  }

  applyLightingPreset(preset = {}) {
    const sunDir = preset.sunDirection || [-0.46, -0.72, -0.52];
    this.sunDir.set(sunDir[0], sunDir[1], sunDir[2]).normalize();
    if (this.sunDir.y > -0.1) this.sunDir.y = -0.22;
    this.sunDir.normalize();

    this.sun.color.set(preset.sunColor ?? 0xfff0d4);
    this.sun.intensity = preset.sunIntensity ?? 3.85;
    this.hemi.color.set(preset.hemiSky ?? 0x7cb8ff);
    this.hemi.groundColor.set(preset.hemiGround ?? 0x995830);
    this.hemi.intensity = preset.hemiIntensity ?? 0.56;
    this.fill.color.set(preset.fillColor ?? 0x6f9fd8);
    this.fill.intensity = preset.fillIntensity ?? 0.34;

    // Update Sun-Directional Atmospheric Scattering (Rayleigh + Mie + Valley Dust)
    const au = this.atmosphereUniforms;
    const a = preset.atmosphere || {};
    au.uAtmSunDir.value.copy(this.sunDir).negate().normalize();
    au.uAtmRayleighColor.value.set(a.rayleighColor ?? preset.atmRayleighColor ?? 0x9ab8d6);
    au.uAtmMieColor.value.set(a.mieColor ?? preset.atmMieColor ?? 0xffdda6);
    au.uAtmDustColor.value.set(a.dustColor ?? preset.atmDustColor ?? preset.fogColor ?? 0xd0b292);
    au.uAtmDensity.value = a.density ?? preset.atmDensity ?? preset.fogDensity ?? 0.00054;
    au.uAtmHeightFalloff.value = a.heightFalloff ?? preset.atmHeightFalloff ?? 0.0095;
    au.uAtmBaseHeight.value = a.baseHeight ?? preset.atmBaseHeight ?? 82.0;
    au.uAtmMieStrength.value = a.mieStrength ?? preset.atmMieStrength ?? 0.44;

    if (this.cinematicPass) {
      this.cinematicPass.uniforms.uExposure.value = preset.exposure ?? 1.04;
      this.cinematicPass.uniforms.uVignettePower.value = preset.vignettePower ?? 0.18;
      this.cinematicPass.uniforms.uSunColor.value.set(preset.sunHaloColor ?? preset.sunColor ?? 0xffd296);
      if (preset.lutStrength !== undefined) {
        this.cinematicPass.uniforms.uLutStrength.value = preset.lutStrength;
      }
    }
    if (this.bloomPass) {
      this.bloomPass.strength = preset.bloomStrength ?? 0.16;
      this.bloomPass.threshold = preset.bloomThreshold ?? 1.24;
      this.bloomPass.radius = preset.bloomRadius ?? 0.45;
    }

    if (this.sunHalo) {
      this.sunHalo.material.color.set(preset.sunHaloColor ?? preset.sunColor ?? 0xffe4b8);
      this.sunHalo.material.opacity = preset.sunHaloOpacity ?? 0.52;
      const hs = preset.sunHaloSize ?? 380;
      this.sunHalo.scale.set(hs, hs, 1);
    }

    // Keep subtle scene fog for props/trees while terrain/mountains use full directional Rayleigh+Mie scatter!
    const fogColor = new THREE.Color(preset.fogColor ?? 0xd0b89c);
    this.scene.fog = new THREE.FogExp2(fogColor, (preset.fogDensity ?? 0.00052) * 0.85);
    if (!this._skyTex) this.applyProceduralSky(preset, fogColor);
  }

  /**
   * Zero-asset sky for presets without an equirectangular HDR: a gradient baked from the preset's atmosphere
   * colours (zenith from the Rayleigh colour, horizon = scene fog so terrain scatter blends into it, a Mie-coloured
   * glow band that strengthens as the sun gets lower, weather-dependent clouds). Used as `scene.background` and,
   * PMREM-filtered, as `scene.environment`, so car paint and metal reflect the same sky the camera sees.
   * `preset.sky` (see `bakeGradientSkyTexture`) overrides any derived component.
   */
  applyProceduralSky(preset = {}, fogColor = new THREE.Color(preset.fogColor ?? 0xd0b89c)) {
    const a = preset.atmosphere || {};
    const lin = (c) => [c.r, c.g, c.b];
    const rayleigh = new THREE.Color(a.rayleighColor ?? preset.atmRayleighColor ?? 0x9ab8d6);
    const mie = new THREE.Color(a.mieColor ?? preset.atmMieColor ?? 0xffdda6);
    const sunLow = 1 - Math.min(1, Math.abs(this.sunDir.y) / 0.72);
    const mode = preset.weatherMode || "clear";
    const clouds = mode === "rain"
      ? { coverage: 0.88, color: lin(fogColor.clone().multiplyScalar(0.55)), scale: 1.0, seed: 5.3 }
      : mode === "sandstorm"
        ? { coverage: 0.8, color: lin(fogColor.clone().lerp(mie, 0.25).multiplyScalar(0.9)), scale: 0.9, seed: 2.6 }
        : { coverage: 0.48, color: lin(fogColor.clone().lerp(new THREE.Color(1, 1, 1), 0.35)), scale: 1.3, seed: 1.9 };
    const sky = {
      zenith: lin(rayleigh.clone().multiplyScalar(mode === "clear" ? 0.5 : 0.7)),
      horizon: lin(fogColor),
      ground: lin(fogColor.clone().multiplyScalar(0.32)),
      glow: { color: lin(mie), intensity: 0.22 + 0.7 * sunLow, height: 0.14 + 0.08 * sunLow },
      clouds,
      ...(preset.sky || {}),
    };
    const tex = bakeGradientSkyTexture(sky, { width: this.mobile ? 128 : 256, height: this.mobile ? 64 : 128 });
    this._envTarget?.dispose();
    this._proceduralSkyTex?.dispose();
    this._proceduralSkyTex = tex;
    this._envTarget = this._pmrem.fromEquirectangular(tex);
    this.scene.background = tex;
    this.scene.environment = this._envTarget.texture;
    if ("environmentIntensity" in this.scene) this.scene.environmentIntensity = preset.envIntensity ?? 0.86;
    if ("backgroundIntensity" in this.scene) this.scene.backgroundIntensity = preset.backgroundIntensity ?? 1.0;
    return tex;
  }

  loadEquirectSkybox(url, opts = {}) {
    return this.loadEquirectangularSky(url, opts);
  }

  loadEquirectangularSky(url, { envIntensity = 0.92, backgroundIntensity = 1.0 } = {}) {
    return new Promise((resolve, reject) => {
      const loader = new THREE.TextureLoader();
      loader.load(
        url,
        (tex) => {
          tex.mapping = THREE.EquirectangularReflectionMapping;
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.needsUpdate = true;

          this._envTarget?.dispose();
          this._skyTex?.dispose();
          this._proceduralSkyTex?.dispose();
          this._proceduralSkyTex = null;
          this._skyTex = tex;
          this._envTarget = this._pmrem.fromEquirectangular(tex);
          this.scene.background = tex;
          this.scene.environment = this._envTarget.texture;
          if ("environmentIntensity" in this.scene) this.scene.environmentIntensity = envIntensity;
          if ("backgroundIntensity" in this.scene) this.scene.backgroundIntensity = backgroundIntensity;
          resolve(tex);
        },
        undefined,
        reject,
      );
    });
  }

  followSun(focus) {
    if (!this.sun || !focus) return;
    const snap = (this.shadowRadius * 2) / this.shadowSize;
    const fx = Math.round(focus.x / snap) * snap;
    const fy = Math.round(focus.y / snap) * snap;
    const fz = Math.round(focus.z / snap) * snap;
    this.sun.target.position.set(fx, fy, fz);
    this.sun.position.set(fx, fy, fz).addScaledVector(this.sunDir, -180);

    if (this.sunHalo) {
      this.sunHalo.position.copy(this.camera.position).addScaledVector(this.sunDir, -1800);
    }

    if (this.cinematicPass) {
      this.camera.getWorldDirection(_camFwd);
      const toSunX = -this.sunDir.x;
      const toSunY = -this.sunDir.y;
      const toSunZ = -this.sunDir.z;
      const facing = Math.max(0, _camFwd.x * toSunX + _camFwd.y * toSunY + _camFwd.z * toSunZ);
      _sunNdc.copy(this.camera.position).addScaledVector(this.sunDir, -1800).project(this.camera);
      this.cinematicPass.uniforms.uSunScreenPos.value.set(_sunNdc.x * 0.5 + 0.5, _sunNdc.y * 0.5 + 0.5);
      this.cinematicPass.uniforms.uSunVisibility.value = Math.pow(facing, 2.4);
    }
  }

  render() {
    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  getDrawingBufferSize(target) {
    return this.renderer.getDrawingBufferSize(target);
  }

  dispose() {
    if (typeof removeEventListener === "function") removeEventListener("resize", this._onResize);
    this.volumetricDustPass?.dispose?.();
    this.gtaoPass?.dispose?.();
    this.composer?.dispose();
    this._envTarget?.dispose();
    this._skyTex?.dispose();
    this._proceduralSkyTex?.dispose();
    this._pmrem?.dispose();
    this.renderer.dispose();
  }
}
