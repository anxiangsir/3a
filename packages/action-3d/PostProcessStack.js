// HDR Post-processing stack (HalfFloat MSAA EffectComposer -> GTAO -> Selective HDR Bloom ->
// Vignette -> ToneMapping Output -> 3D LUT Color Grading) and procedural HDR SkyGradient baker.
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { LUTPass } from "three/addons/postprocessing/LUTPass.js";

const sat = (x) => Math.min(1, Math.max(0, x));
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const scale3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];

function toLinearTriplet(c, fallbackHex = 0x8899aa) {
  const col = new THREE.Color(c ?? fallbackHex);
  return [col.r, col.g, col.b];
}

function hash3(x, y, z) {
  let h = (Math.imul(x | 0, 0x8da6b343) ^ Math.imul(y | 0, 0xd8163841) ^ Math.imul(z | 0, 0xcb1ab31f)) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 0x5bd1e995) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return (h & 0xffffff) / 16777216;
}

function valueNoise3D(px, py, pz) {
  const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
  const fx = px - ix, fy = py - iy, fz = pz - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  let acc = 0;
  for (let k = 0; k < 8; k++) {
    const dx = k & 1, dy = (k >> 1) & 1, dz = (k >> 2) & 1;
    const w = (dx ? ux : 1 - ux) * (dy ? uy : 1 - uy) * (dz ? uz : 1 - uz);
    acc += w * hash3(ix + dx, iy + dy, iz + dz);
  }
  return acc;
}

function getRenderableHdrType(renderer) {
  const gl = renderer?.getContext?.();
  if (!gl) return THREE.UnsignedByteType;
  const hasColorFloat = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
  return hasColorFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
}

/**
 * Bakes an analytic HDR gradient sky dome (`zenith`, `horizon`, `ground`, optional `glow` and 3D `clouds`)
 * into an equirectangular `HalfFloatType` `THREE.DataTexture` suitable for `scene.background` and PMREM IBL
 * (including mobile GPUs without `OES_texture_float_linear`).
 */
export function bakeGradientSkyTexture(desc = {}, { width = 512, height = 256 } = {}) {
  const I = desc.intensity ?? 1;
  const zenith = scale3(Array.isArray(desc.zenith) ? desc.zenith : toLinearTriplet(desc.zenith, 0x768c96), I);
  const horizon = scale3(Array.isArray(desc.horizon) ? desc.horizon : toLinearTriplet(desc.horizon, 0xcac0a4), I);
  const ground = scale3(Array.isArray(desc.ground) ? desc.ground : toLinearTriplet(desc.ground, 0x6b6454), I);
  const glow = desc.glow
    ? {
        c: scale3(Array.isArray(desc.glow.color) ? desc.glow.color : toLinearTriplet(desc.glow.color, 0xe3c38d), (desc.glow.intensity ?? 0.5) * I),
        h: Math.max(desc.glow.height ?? 0.15, 1e-3),
      }
    : null;
  const clouds = desc.clouds
    ? {
        coverage: desc.clouds.coverage ?? 0.65,
        base: scale3(Array.isArray(desc.clouds.color) ? desc.clouds.color : toLinearTriplet(desc.clouds.color, 0x727977), I),
        scale: Math.max(desc.clouds.scale ?? 1, 0.05),
        seed: desc.clouds.seed ?? 0,
      }
    : null;

  const px = new Uint16Array(width * height * 4);
  const toHalf = THREE.DataUtils.toHalfFloat;
  for (let y = 0; y < height; y++) {
    const lat = ((y + 0.5) / height - 0.5) * Math.PI;
    const dy = Math.sin(lat);
    const cosLat = Math.cos(lat);
    for (let x = 0; x < width; x++) {
      const phi = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
      const dx = Math.cos(phi) * cosLat;
      const dz = Math.sin(phi) * cosLat;
      let rgb;
      if (dy < 0) {
        rgb = lerp3(horizon, ground, Math.min(-dy / 0.08, 1));
      } else {
        const e = Math.asin(Math.min(1, dy));
        rgb = lerp3(horizon, zenith, Math.pow(e / (0.5 * Math.PI), 0.45));
        if (glow) {
          const k = Math.exp(-e / glow.h);
          rgb = [rgb[0] + glow.c[0] * k, rgb[1] + glow.c[1] * k, rgb[2] + glow.c[2] * k];
        }
        if (clouds) {
          const k = 1.6 / clouds.scale;
          const cy = Math.max(dy, 0.04);
          const qx = (dx / cy) * k;
          const qy = clouds.seed * 7.31 * k;
          const qz = (dz / cy) * k;
          let n = 0, amp = 0.5, f = 1;
          for (let o = 0; o < 5; o++) {
            n += amp * valueNoise3D(qx * f + o * 17, qy * f + o * 17, qz * f + o * 17);
            amp *= 0.5;
            f *= 2.03;
          }
          const dens = sat((n - (1 - clouds.coverage)) / 0.18);
          const fade = Math.min(dy / 0.06, 1);
          const under = 1 + 0.8 * Math.exp(-e / 0.35);
          rgb = lerp3(rgb, scale3(clouds.base, under), dens * fade * 0.9);
        }
      }
      const o = (y * width + x) * 4;
      px[o] = toHalf(rgb[0]);
      px[o + 1] = toHalf(rgb[1]);
      px[o + 2] = toHalf(rgb[2]);
      px[o + 3] = toHalf(1);
    }
  }

  const tex = new THREE.DataTexture(px, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** Creates a linear-filtered `size × size × size` RGBA `THREE.Data3DTexture` for post-tonemap 3D LUT grading. */
export function createLut3DTexture(bytes, size = 16) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const lut = new THREE.Data3DTexture(data, size, size, size);
  lut.format = THREE.RGBAFormat;
  lut.magFilter = THREE.LinearFilter;
  lut.minFilter = THREE.LinearFilter;
  lut.needsUpdate = true;
  return lut;
}

const VIGNETTE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    intensity: { value: 0.35 },
    aspect: { value: 9 / 16 },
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
    uniform float intensity;
    uniform float aspect;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 d = (vUv - 0.5) * vec2(1.0, aspect) * 2.0;
      float v = 1.0 / (1.0 + dot(d, d) * intensity);
      gl_FragColor = vec4(c.rgb * v * v, c.a);
    }
  `,
};

// Canonical slot order of the stack's own passes; `insertPass` anchors resolve against it even when a slot is off.
const STACK_SLOTS = ["scene", "gtao", "bloom", "vignette", "output", "lut"];

/**
 * Composable linear-HDR post-processing pipeline:
 * `RenderPass` -> optional `GTAOPass` -> optional HDR `UnrealBloomPass` -> optional `VignettePass` ->
 * `OutputPass` (tone mapping + sRGB) -> optional 3D `LUTPass`.
 * Opt-in `scenePass` replaces the `RenderPass` with any pass that renders the scene into the composer's read
 * buffer, e.g. the Mob-SS `TemporalUpscalePass` from `build/3a.t1.module.js` (kept out of this bundle because the
 * ported Mob-SS code is CC BY-NC 4.0): the scene renders at reduced resolution and is upscaled before post FX.
 * Extra passes (e.g. the stylization passes in `StylizePasses.js`) are opt-in through `insertPass`; none by default.
 */
export class PostProcessStack {
  constructor(renderer, scene, camera, {
    width = typeof innerWidth === "number" ? innerWidth : 1280,
    height = typeof innerHeight === "number" ? innerHeight : 720,
    samples = 4,
    gtao = null,
    bloom = null,
    vignette = 0,
    lut = null,
    scenePass = null,
  } = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    const rtType = getRenderableHdrType(renderer);
    const target = new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
      type: rtType,
      samples: rtType === THREE.HalfFloatType ? samples : 0,
    });
    this.composer = new EffectComposer(renderer, target);
    this.composer.setPixelRatio(renderer.getPixelRatio?.() ?? 1);
    this.composer.setSize(Math.max(1, width), Math.max(1, height));

    this.scenePass = scenePass;
    this.renderPass = scenePass || new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);

    this.gtaoPass = null;
    if (gtao && rtType === THREE.HalfFloatType) {
      const ao = new GTAOPass(scene, camera, Math.max(1, width), Math.max(1, height));
      ao.updateGtaoMaterial({
        radius: gtao.radius ?? 0.65,
        distanceExponent: gtao.distanceExponent ?? 1.5,
        thickness: gtao.thickness ?? 0.8,
        distanceFallOff: gtao.distanceFallOff ?? 1,
      });
      ao.blendIntensity = gtao.blendIntensity ?? 0.55;
      this.composer.addPass(ao);
      this.gtaoPass = ao;
    }

    this.bloomPass = null;
    if (bloom && rtType === THREE.HalfFloatType) {
      const bp = new UnrealBloomPass(
        new THREE.Vector2(Math.max(1, width), Math.max(1, height)),
        bloom.strength ?? 0.24,
        bloom.radius ?? 0.58,
        bloom.threshold ?? 5.5,
      );
      this.composer.addPass(bp);
      this.bloomPass = bp;
    }

    this.vignettePass = null;
    if (vignette > 0) {
      const vp = new ShaderPass(VIGNETTE_SHADER);
      vp.uniforms.intensity.value = vignette;
      vp.uniforms.aspect.value = height / Math.max(1, width);
      this.composer.addPass(vp);
      this.vignettePass = vp;
    }

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    this.lutPass = null;
    if (lut) {
      const tex = lut.texture?.isData3DTexture
        ? lut.texture
        : createLut3DTexture(lut.bytes ?? lut, lut.size ?? 16);
      const lp = new LUTPass({ lut: tex, intensity: lut.intensity ?? 0.86 });
      this.composer.addPass(lp);
      this.lutPass = lp;
    }

    /** Passes added through `insertPass`, in insertion order. Empty unless the caller opts in. */
    this.insertedPasses = [];
    this._insertKeys = new Map();
  }

  setCamera(camera) {
    this.camera = camera;
    this.renderPass.camera = camera;
    if (this.gtaoPass) this.gtaoPass.camera = camera;
    for (let i = 0; i < this.insertedPasses.length; i++) this.insertedPasses[i].setCamera?.(camera);
  }

  /**
   * Inserts an extra EffectComposer pass relative to the stack's slots
   * (`"scene" | "gtao" | "bloom" | "vignette" | "output" | "lut"`), e.g. `{ before: "bloom" }` for linear-HDR
   * fixes such as a NaN guard or `{ after: "output" }` for display-referred effects such as palette quantization.
   * Anchors resolve by slot order, so `{ before: "bloom" }` still lands before vignette/output when bloom is off;
   * `{ after: "scene" }` and `{ before: "gtao" }` name the same gap. Passes sharing a gap keep insertion order.
   * Defaults to `{ before: "output" }`.
   * @param {import("three/addons/postprocessing/Pass.js").Pass} pass
   * @param {{ before?: string, after?: string }} [where]
   * @returns {import("three/addons/postprocessing/Pass.js").Pass} the inserted pass
   */
  insertPass(pass, { before, after } = {}) {
    if (before != null && after != null) throw new TypeError("PostProcessStack.insertPass: pass either `before` or `after`, not both");
    const anchor = before ?? after ?? "output";
    const slot = STACK_SLOTS.indexOf(anchor);
    if (slot < 0 || (anchor === "scene" && after == null)) {
      throw new RangeError(`PostProcessStack.insertPass: invalid anchor ${before != null ? "before" : "after"} "${anchor}"`);
    }
    // Gap key: before slot s = s - 0.5, after slot s = s + 0.5; land after every pass whose key is <= it.
    const key = after != null ? slot + 0.5 : slot - 0.5;
    const passes = this.composer.passes;
    let index = passes.length;
    for (let i = 0; i < passes.length; i++) {
      if (this._slotOf(passes[i]) > key) {
        index = i;
        break;
      }
    }
    this.composer.insertPass(pass, index);
    this.insertedPasses.push(pass);
    this._insertKeys.set(pass, key);
    pass.setCamera?.(this.camera);
    return pass;
  }

  /** Removes a pass added through `insertPass`; returns `false` when it was not inserted. */
  removePass(pass) {
    const i = this.insertedPasses.indexOf(pass);
    if (i < 0) return false;
    this.insertedPasses.splice(i, 1);
    this._insertKeys.delete(pass);
    this.composer.removePass(pass);
    return true;
  }

  _slotOf(pass) {
    if (pass === this.renderPass) return 0;
    if (pass === this.gtaoPass) return 1;
    if (pass === this.bloomPass) return 2;
    if (pass === this.vignettePass) return 3;
    if (pass === this.outputPass) return 4;
    if (pass === this.lutPass) return 5;
    return this._insertKeys.get(pass) ?? Number.NaN;
  }

  setSize(width, height) {
    const w = Math.max(1, width | 0);
    const h = Math.max(1, height | 0);
    this.composer.setSize(w, h);
    this.bloomPass?.setSize(w, h);
    if (this.vignettePass) {
      this.vignettePass.uniforms.aspect.value = h / w;
    }
  }

  render() {
    this.composer.render();
  }

  dispose() {
    this.composer.dispose?.();
    this.scenePass?.dispose?.();
  }
}
