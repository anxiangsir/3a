// Interactive shallow-water blood pool, diffusing fresh blood, planar pool reflection,
// depth-reconstructed dry-floor blood decals, and bind-space skinned body blood stains.
// Generalized 2D shallow-water heightfield fluid & deferred decal shaders for 3D action arenas.
import * as THREE from "three";
import { Reflector } from "three/addons/objects/Reflector.js";

const DEFAULT_SKY_OCCLUSION = [Math.sin((5 * Math.PI) / 180), Math.sin((32 * Math.PI) / 180)];
const DEFAULT_FLOATER_TINT = [0.276042, 0.07547, 0.036844];
const DEFAULT_FLOATER_OPACITY = 0.88;
const DEFAULT_FLOATER_ALBEDO = 0.5;
const DEFAULT_FRESH_BLOOD = [0.24, 0.018, 0.014];
const DEFAULT_WATER_F0 = 0.08 * 0.5;
const DEFAULT_EXTINCTION = [6.5, 14.0, 18.0];

const REFLECTION_LAYER = 3;
const _tmpP = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _mi = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _att = new THREE.Vector3();

/**
 * Generates a tileable procedural normal + height DataTexture matching the role of T_WaterDetail_03
 * (RG = XY normal slope, B = Z, A = surface height / floater mask) for zero-asset setups.
 */
export function makeProceduralWaveTexture(size = 256) {
  const heights = new Float32Array(size * size);
  const bytes = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      const h =
        0.5 +
        0.16 * Math.sin(2 * u + Math.sin(3 * v)) +
        0.12 * Math.cos(3 * v - Math.sin(2 * u)) +
        0.09 * Math.sin(7 * u + 5 * v) +
        0.07 * Math.cos(11 * u - 9 * v) +
        0.05 * Math.sin(19 * u + 13 * v) +
        0.04 * Math.cos(29 * v - 17 * u);
      heights[y * size + x] = THREE.MathUtils.clamp(h, 0, 1);
    }
  }
  const at = (x, y) => heights[((y + size) % size) * size + ((x + size) % size)];
  const pack = (n) => Math.round(THREE.MathUtils.clamp(n, 0, 1) * 255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const gx = (at(x - 1, y) - at(x + 1, y)) * 2.4;
      const gy = (at(x, y - 1) - at(x, y + 1)) * 2.4;
      const inv = 1 / Math.hypot(gx, gy, 1);
      bytes[i] = pack(gx * inv * 0.5 + 0.5);
      bytes[i + 1] = pack(gy * inv * 0.5 + 0.5);
      bytes[i + 2] = pack(inv * 0.5 + 0.5);
      bytes[i + 3] = pack(at(x, y));
    }
  }
  const tex = new THREE.DataTexture(bytes, size, size);
  tex.name = "3a-procedural-wave-detail";
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Linearized shallow-water height equation with finite-volume fluxes and reflective dry boundaries.
 * Units are metres/seconds; fixed sub-steps obey CFL. Packs [dxSlope, dzSlope, foam, height] into RGBA bytes.
 */
export class ShallowWater {
  constructor(cols, rows, width, length, depths, opts = {}) {
    this.cols = cols;
    this.rows = rows;
    this.dx = width / (cols - 1);
    this.dz = length / (rows - 1);
    this.depths = depths;
    this.gravity = opts.gravity ?? 9.81;
    this.dryThreshold = opts.dryThreshold ?? 0.035;
    this.dampingRate = opts.dampingRate ?? 1.0;
    this.foamDecayRate = opts.foamDecayRate ?? 1.5;
    this.foamVelocityThreshold = opts.foamVelocityThreshold ?? 0.13;
    this.maxHeight = opts.maxHeight ?? 0.16;

    this.height = new Float32Array(cols * rows);
    this.velocity = new Float32Array(cols * rows);
    this.nextVelocity = new Float32Array(cols * rows);
    this.foam = new Float32Array(cols * rows);
    this.pixels = new Uint8Array(cols * rows * 4);

    let maxDepth = 0.05;
    for (let i = 0; i < depths.length; i++) if (depths[i] > maxDepth) maxDepth = depths[i];
    this.stepSize = Math.min(
      1 / 60,
      0.45 / Math.sqrt(this.gravity * maxDepth * (1 / this.dx ** 2 + 1 / this.dz ** 2)),
    );
    this.accumulator = 0;
    this.reset();
  }

  reset() {
    this.height.fill(0);
    this.velocity.fill(0);
    this.nextVelocity.fill(0);
    this.foam.fill(0);
    this.accumulator = 0;
    this.encode();
  }

  /** Injects an approximately zero-net-volume radial ring impulse (depressed centre, raised rim). */
  impulse(x, z, strength = 0.4, radius = 0.7) {
    const cx = x / this.dx;
    const cz = z / this.dz;
    const rx = (radius * 2) / this.dx;
    const rz = (radius * 2) / this.dz;
    const r2Inv = 1 / (radius * radius);
    const s = Math.min(1, Math.max(0, strength)) * 1.1;
    const dry = this.dryThreshold;
    const j0 = Math.max(0, Math.floor(cz - rz));
    const j1 = Math.min(this.rows - 1, Math.ceil(cz + rz));
    const i0 = Math.max(0, Math.floor(cx - rx));
    const i1 = Math.min(this.cols - 1, Math.ceil(cx + rx));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * this.cols + i;
        if (this.depths[k] < dry) continue;
        const r2 = ((i - cx) * this.dx) ** 2 + ((j - cz) * this.dz) ** 2;
        const q = r2 * r2Inv;
        const force = (q - 1) * Math.exp(-q) * s;
        this.velocity[k] = Math.max(-1.2, Math.min(1.2, this.velocity[k] + force));
      }
    }
  }

  step(dt) {
    const { cols, rows, height: h, velocity: v, nextVelocity: nv, depths: d, foam } = this;
    const ix = 1 / this.dx ** 2;
    const iz = 1 / this.dz ** 2;
    const damping = Math.exp(-this.dampingRate * dt);
    const foamDecay = Math.exp(-this.foamDecayRate * dt);
    const g = this.gravity;
    const dry = this.dryThreshold;
    const maxH = this.maxHeight;
    const foamThresh = this.foamVelocityThreshold;

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        if (d[i] < dry) {
          nv[i] = 0;
          continue;
        }
        let flux = 0;
        // min(depth) is symmetric across shared cell faces: reflective zero-flux across dry cells & basin edge.
        if (x > 0 && d[i - 1] >= dry) flux += Math.min(d[i], d[i - 1]) * (h[i - 1] - h[i]) * ix;
        if (x < cols - 1 && d[i + 1] >= dry) flux += Math.min(d[i], d[i + 1]) * (h[i + 1] - h[i]) * ix;
        if (y > 0 && d[i - cols] >= dry) flux += Math.min(d[i], d[i - cols]) * (h[i - cols] - h[i]) * iz;
        if (y < rows - 1 && d[i + cols] >= dry) flux += Math.min(d[i], d[i + cols]) * (h[i + cols] - h[i]) * iz;
        nv[i] = (v[i] + g * flux * dt) * damping;
      }
    }
    for (let i = 0; i < h.length; i++) {
      v[i] = nv[i];
      h[i] = Math.max(-Math.min(d[i] * 0.35, maxH), Math.min(maxH, h[i] + v[i] * dt));
      foam[i] = Math.min(1, foam[i] * foamDecay + Math.max(0, Math.abs(v[i]) - foamThresh) * dt * 2);
    }
  }

  update(dt) {
    this.accumulator = Math.min(this.accumulator + Math.max(0, dt), this.stepSize * 6);
    let changed = false;
    while (this.accumulator + 1e-9 >= this.stepSize) {
      this.step(this.stepSize);
      this.accumulator = Math.max(0, this.accumulator - this.stepSize);
      changed = true;
    }
    if (changed) this.encode();
    return changed;
  }

  encode() {
    const { cols, rows, height: h, pixels, depths: d } = this;
    const dry = this.dryThreshold;
    const heightSpan = this.maxHeight * 2;
    const pack = (n) => Math.round(Math.max(0, Math.min(255, n)));
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const left = x > 0 && d[i - 1] > dry ? h[i - 1] : h[i];
        const right = x < cols - 1 && d[i + 1] > dry ? h[i + 1] : h[i];
        const back = y > 0 && d[i - cols] > dry ? h[i - cols] : h[i];
        const front = y < rows - 1 && d[i + cols] > dry ? h[i + cols] : h[i];
        pixels[i * 4] = pack(128 + ((right - left) / (2 * this.dx)) * 255);
        pixels[i * 4 + 1] = pack(128 + ((front - back) / (2 * this.dz)) * 255);
        pixels[i * 4 + 2] = pack(this.foam[i] * 255);
        pixels[i * 4 + 3] = pack(128 + (h[i] / heightSpan) * 255);
      }
    }
  }
}

/**
 * Diffusing fresh blood density field (0..1) over wet cells.
 * Explicit Laplacian diffusion automatically sub-stepped for stability, fading back into the aged pool.
 */
export class FreshBlood {
  constructor(cols, rows, dx, dz, depths, { diffusion = 0.05, fade = 45, rate = 20, dryThreshold = 0.035 } = {}) {
    this.cols = cols;
    this.rows = rows;
    this.dx = dx;
    this.dz = dz;
    this.depths = depths;
    this.dryThreshold = dryThreshold;
    this.value = new Float32Array(cols * rows);
    this.next = new Float32Array(cols * rows);
    this.pixels = new Uint8Array(cols * rows);
    this.diffusion = diffusion;
    this.fade = fade;
    this.interval = 1 / rate;
    this.reset();
  }

  reset() {
    this.value.fill(0);
    this.pixels.fill(0);
    this.active = false;
    this.clock = 0;
  }

  /** Adds a Gaussian fresh-blood blob (pool-local metres), peak `amount`, `radius` in metres. */
  add(x, z, amount, radius) {
    const { cols, rows, dx, dz, depths, value, dryThreshold } = this;
    const r2 = radius * radius;
    const i0 = Math.max(0, Math.floor((x - 2 * radius) / dx));
    const i1 = Math.min(cols - 1, Math.ceil((x + 2 * radius) / dx));
    const j0 = Math.max(0, Math.floor((z - 2 * radius) / dz));
    const j1 = Math.min(rows - 1, Math.ceil((z + 2 * radius) / dz));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * cols + i;
        if (depths[k] < dryThreshold) continue;
        const d2 = (i * dx - x) ** 2 + (j * dz - z) ** 2;
        value[k] = Math.min(1, value[k] + amount * Math.exp(-d2 / r2));
        this.active = true;
      }
    }
  }

  step(dt) {
    const { cols, rows, depths, dryThreshold } = this;
    const ix = this.diffusion / this.dx ** 2;
    const iz = this.diffusion / this.dz ** 2;
    const n = Math.max(1, Math.ceil((dt * 2 * (ix + iz)) / 0.9));
    const h = dt / n;
    const keep = Math.exp(-h / this.fade);
    let v = this.value;
    let nv = this.next;
    let peak = 0;
    for (let s = 0; s < n; s++) {
      peak = 0;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const i = y * cols + x;
          const c = v[i];
          if (depths[i] < dryThreshold) {
            nv[i] = 0;
            continue;
          }
          let lap = 0;
          if (x > 0 && depths[i - 1] >= dryThreshold) lap += (v[i - 1] - c) * ix;
          if (x < cols - 1 && depths[i + 1] >= dryThreshold) lap += (v[i + 1] - c) * ix;
          if (y > 0 && depths[i - cols] >= dryThreshold) lap += (v[i - cols] - c) * iz;
          if (y < rows - 1 && depths[i + cols] >= dryThreshold) lap += (v[i + cols] - c) * iz;
          const out = (c + lap * h) * keep;
          nv[i] = out;
          if (out > peak) peak = out;
        }
      }
      const tmp = v;
      v = nv;
      nv = tmp;
    }
    this.value = v;
    this.next = nv;
    for (let i = 0; i < v.length; i++) this.pixels[i] = Math.round(Math.min(1, v[i]) * 255);
    this.active = peak > 0.5 / 255;
  }

  /** Fixed-rate diffusion updates while any fresh blood remains; returns true when `pixels` updated. */
  update(dt) {
    if (!this.active) return false;
    this.clock += Math.max(0, dt);
    if (this.clock < this.interval) return false;
    this.step(Math.min(this.clock, 0.25));
    this.clock = 0;
    return true;
  }
}

/**
 * Patches a MeshStandardMaterial with the shallow-water blood pool vertex displacement & fragment optical composite:
 * dual-scale advected wave normals, floater scum, fresh blood overlay, depth-validated screen-space refraction,
 * Beer-Lambert wavelength extinction, Schlick Fresnel, and planar mirror / occluded environment reflection.
 */
export function patchBloodWaterShader(shader, opts = {}) {
  const reflection = typeof opts === "boolean" ? opts : !!opts.reflection;
  const skyOcclusion = opts.skyOcclusion || DEFAULT_SKY_OCCLUSION;
  const floaterTint = opts.floaterTint || DEFAULT_FLOATER_TINT;
  const floaterAlbedo = opts.floaterAlbedo ?? DEFAULT_FLOATER_ALBEDO;
  const floaterOpacity = opts.floaterOpacity ?? DEFAULT_FLOATER_OPACITY;
  const freshBlood = opts.freshBlood || DEFAULT_FRESH_BLOOD;
  const waterF0 = opts.waterF0 ?? DEFAULT_WATER_F0;
  const extinction = opts.extinction || DEFAULT_EXTINCTION;
  const heightSpan = opts.heightSpan ?? 0.32;
  const bodyColorA = opts.bodyColorA || [0.044, 0.019, 0.015];
  const bodyColorB = opts.bodyColorB || [0.054, 0.023, 0.017];
  const scatterFloor = opts.scatterFloor || [0.009, 0.0006, 0.0002];

  const v3 = (a) => `vec3(${a.map((c) => c.toFixed(5)).join(", ")})`;
  const uniforms = `
    uniform sampler2D poolMask, poolWave, poolState, poolSceneColor, poolSceneDepth, poolMirror, poolFresh;
    uniform float poolTime, poolSceneReady, poolMirrorReady;
    uniform vec2 poolMin, poolSize, poolMaskSize, poolSceneSize, poolNearFar;
    varying vec2 vPoolXZ; varying vec4 vPoolMirror;
    const vec2 POOL_SKY_OCCLUSION = vec2(${skyOcclusion.map((s) => s.toFixed(4)).join(", ")});
    const vec3 POOL_FLOATER_TINT = ${v3(floaterTint.map((c) => c * floaterAlbedo))};
    const float POOL_FLOATER_OPACITY = ${floaterOpacity.toFixed(3)};
    const vec3 POOL_FRESH_BLOOD = ${v3(freshBlood)};
    float poolEyeDepth(float d) { return poolNearFar.x * poolNearFar.y / (poolNearFar.y - d * (poolNearFar.y - poolNearFar.x)); }
  `;

  shader.vertexShader = shader.vertexShader
    .replace(
      "#include <common>",
      `#include <common>
      uniform sampler2D poolState; uniform vec2 poolMin, poolSize, poolMaskSize; uniform mat4 poolMirrorMatrix;
      varying vec2 vPoolXZ; varying vec4 vPoolMirror;`,
    )
    .replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      vec2 simUV = ((modelMatrix * vec4(position, 1.0)).xz - poolMin) / poolSize;
      vec2 stateUV = (simUV * (poolMaskSize - 1.0) + 0.5) / poolMaskSize;
      float waveHeight = (texture2D(poolState, stateUV).a - 128.0 / 255.0) * ${heightSpan.toFixed(3)};
      transformed.y += waveHeight;`,
    )
    .replace(
      "#include <worldpos_vertex>",
      `#include <worldpos_vertex>
      vec4 poolWorld = modelMatrix * vec4(transformed, 1.0);
      vPoolXZ = poolWorld.xz; vPoolMirror = poolMirrorMatrix * poolWorld;`,
    );

  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", "#include <common>\n" + uniforms)
    .replace(
      "#include <color_fragment>",
      `#include <color_fragment>
      vec2 poolUV = (vPoolXZ - poolMin) / poolSize;
      vec2 maskUV = (poolUV * (poolMaskSize - 1.0) + 0.5) / poolMaskSize;
      float floorDepth = texture2D(poolMask, maskUV).r;
      if (floorDepth < 0.025) discard;
      vec2 screenUV = gl_FragCoord.xy / poolSceneSize;
      float waterZ = vViewPosition.z;
      float opaqueZ = poolEyeDepth(texture2D(poolSceneDepth, screenUV).r);
      float gap = mix(floorDepth, max(0.0, opaqueZ - waterZ), poolSceneReady);
      float shore = smoothstep(0.006, 0.11, gap) * smoothstep(0.025, 0.13, floorDepth);
      vec2 edgeMeters = min(poolUV, 1.0 - poolUV) * poolSize;
      shore *= smoothstep(0.0, 0.5, min(edgeMeters.x, edgeMeters.y));
      vec4 broad = texture2D(poolWave, vPoolXZ * 0.18 + vec2(poolTime * 0.01, -poolTime * 0.008));
      vec4 fine = texture2D(poolWave, vPoolXZ * 0.73 + broad.rg * 0.13 + vec2(-poolTime * 0.018, poolTime * 0.013));
      vec4 state = texture2D(poolState, maskUV);
      float stains = smoothstep(0.46, 0.8, broad.a * 0.6 + fine.a * 0.4);
      float foam = clamp(state.b * 0.65 + (1.0 - shore) * stains * 0.15, 0.0, 0.65);
      diffuseColor.rgb = mix(${v3(bodyColorA)}, ${v3(bodyColorB)}, stains * 0.25 + foam);
      float floater = smoothstep(0.62, 0.9, fine.a * 0.65 + broad.a * 0.35) * shore * POOL_FLOATER_OPACITY;
      diffuseColor.rgb = mix(diffuseColor.rgb, POOL_FLOATER_TINT, floater);
      float fresh = smoothstep(0.0, 0.45, texture2D(poolFresh, maskUV).r);
      diffuseColor.rgb = mix(diffuseColor.rgb, POOL_FRESH_BLOOD, fresh);
      floater *= 1.0 - fresh;
      diffuseColor.a = shore;`,
    )
    .replace(
      "#include <normal_fragment_maps>",
      `#include <normal_fragment_maps>
      vec2 hL = texture2D(poolState, maskUV - vec2(1.0 / poolMaskSize.x, 0.0)).aa;
      vec2 hR = texture2D(poolState, maskUV + vec2(1.0 / poolMaskSize.x, 0.0)).aa;
      float hB = texture2D(poolState, maskUV - vec2(0.0, 1.0 / poolMaskSize.y)).a;
      float hF = texture2D(poolState, maskUV + vec2(0.0, 1.0 / poolMaskSize.y)).a;
      vec2 waterSlope = vec2(hR.x - hL.x, hF - hB) * 1.6;
      vec2 flow = (state.rg - 128.0 / 255.0) * 2.0;
      vec2 slope = waterSlope + flow * 0.12;
      slope += (broad.rg * 2.0 - 1.0) * 0.13 + (fine.rg * 2.0 - 1.0) * 0.075;
      normal = normalize(mat3(viewMatrix) * vec3(-slope.x, 1.0, -slope.y));
      roughnessFactor = 0.19 + stains * 0.12 + foam * 0.12;`,
    )
    .replace(
      "vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;",
      `
      vec2 viewSlope = (mat3(viewMatrix) * vec3(slope.x, 0.0, slope.y)).xy;
      vec2 offset = viewSlope * 0.03 * clamp(gap, 0.0, 1.0) / max(1.0, waterZ * 0.2);
      vec2 refractUV = clamp(screenUV + offset, 0.001, 0.999);
      float refractZ = poolEyeDepth(texture2D(poolSceneDepth, refractUV).r);
      if (refractZ < waterZ + 0.005) { refractUV = screenUV; refractZ = opaqueZ; }
      float pathLength = clamp((refractZ - waterZ) * length(vViewPosition) / max(waterZ, 0.1), 0.0, 5.0);
      pathLength = mix(floorDepth, pathLength, poolSceneReady);
      vec3 transmission = exp(-${v3(extinction)} * pathLength * (1.0 + stains * 0.2 + fresh * 2.0));
      vec3 bottom = texture2D(poolSceneColor, refractUV).rgb;
      vec3 scattering = totalDiffuse + ${v3(scatterFloor)};
      vec3 bodyLight = mix(scattering, bottom * transmission + scattering * (1.0 - transmission), poolSceneReady);
      bodyLight = mix(bodyLight, totalDiffuse, floater);
      float fresnel = ${waterF0.toFixed(3)} + ${(1 - waterF0).toFixed(3)} * pow(1.0 - clamp(dot(normal, geometryViewDir), 0.0, 1.0), 5.0);
      vec3 reflected = reflectedLight.indirectSpecular / max(fresnel, 0.03);
      ${
        reflection
          ? `
        vec2 reflectUV = vPoolMirror.xy / max(vPoolMirror.w, 0.001);
        reflectUV += viewSlope * 0.05 * clamp(5.0 / max(length(vViewPosition), 1.0), 0.25, 1.0);
        vec3 planar = texture2D(poolMirror, clamp(reflectUV, 0.002, 0.998)).rgb;
        reflected = mix(reflected, planar, poolMirrorReady);
      `
          : `
        #ifdef ENVMAP_TYPE_CUBE_UV
          vec3 reflectWorld = transformDirectionByInverseViewMatrix(reflect(-geometryViewDir, normal), viewMatrix);
          vec3 wallDir = normalize(vec3(reflectWorld.x, -max(abs(reflectWorld.y), 0.2), reflectWorld.z));
          vec3 walls = textureCubeUV(envMap, envMapRotation * wallDir, roughnessFactor).rgb * envMapIntensity;
          reflected = mix(walls, reflected, smoothstep(POOL_SKY_OCCLUSION.x, POOL_SKY_OCCLUSION.y, reflectWorld.y));
        #endif
      `
      }
      vec3 outgoingLight = bodyLight * (1.0 - fresnel) + reflected * fresnel +
        reflectedLight.directSpecular + totalEmissiveRadiance;
      outgoingLight = mix(outgoingLight, totalDiffuse * 1.4, foam * 0.35);`,
    );
}

/**
 * Throttled planar mirror reflection for horizontal water/blood basins.
 * Only Layer-3 opaque scenery & explicitly included actors participate; particles and water stay on Layer 0.
 */
export class PoolReflection {
  constructor(
    scene,
    height,
    {
      scenery = null,
      center = new THREE.Vector3(),
      radius = 85,
      textureWidth = 512,
      textureHeight = 288,
      refreshHz = 15,
      lowFpsRefreshHz = 8,
      getFps = null,
    } = {},
  ) {
    this.scene = scene;
    this.refreshHz = refreshHz;
    this.lowFpsRefreshHz = lowFpsRefreshHz;
    this.getFps = getFps;

    this.mirror = new Reflector(new THREE.PlaneGeometry(1, 1), {
      textureWidth,
      textureHeight,
      multisample: 0,
      clipBias: 0.002,
    });
    this.mirror.rotation.x = -Math.PI / 2;
    this.mirror.position.y = height;
    this.mirror.updateMatrixWorld(true);

    const mirrorRt = this.mirror.getRenderTarget();
    const gl = this.scene?.userData?._gl || null;
    if (mirrorRt.texture.type === THREE.HalfFloatType && gl && !(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"))) {
      mirrorRt.texture.type = THREE.UnsignedByteType;
    }
    const tex = mirrorRt.texture;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;

    this.inverse = this.mirror.matrixWorld.clone().invert();
    this.matrix = new THREE.Matrix4();
    this.ready = { value: 0 };
    this.texel = new THREE.Vector2(1 / textureWidth, 1 / textureHeight);
    this.lastUpdate = -Infinity;
    this.lastWidth = 0;
    this.lastHeight = 0;
    this.size = new THREE.Vector2();
    this.marked = new WeakSet();

    if (scenery) this.includeScenery(scenery, center, radius);
    scene?.traverse((o) => {
      if (o.isLight) o.layers.enable(REFLECTION_LAYER);
    });
  }

  includeScenery(root, center = new THREE.Vector3(), radius = 85) {
    root.traverse((o) => {
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      if (mats.some((m) => m?.transparent)) return;
      if (!o.geometry?.boundingSphere) o.geometry?.computeBoundingSphere?.();
      const sphere = o.isInstancedMesh ? o.boundingSphere : o.geometry?.boundingSphere;
      if (!sphere) {
        o.layers.enable(REFLECTION_LAYER);
        return;
      }
      const bounds = sphere.clone().applyMatrix4(o.matrixWorld);
      if (bounds.center.distanceTo(center) - bounds.radius < radius) {
        o.layers.enable(REFLECTION_LAYER);
      }
    });
  }

  includeObject(obj) {
    if (!obj || this.marked.has(obj)) return;
    obj.traverse((o) => {
      if (o.isMesh) o.layers.enable(REFLECTION_LAYER);
    });
    this.marked.add(obj);
  }

  render(renderer, scene, camera) {
    if (camera.position.y <= this.mirror.position.y + 0.03) return;
    const now = performance.now();
    const dims = renderer.getSize(this.size);
    const resized = dims.x !== this.lastWidth || dims.y !== this.lastHeight;
    const fps = this.getFps ? this.getFps() : 60;
    const refresh = fps < 35 ? this.lowFpsRefreshHz : this.refreshHz;
    if (!resized && now - this.lastUpdate < 1000 / refresh) return;
    if (resized) {
      this.lastWidth = dims.x;
      this.lastHeight = dims.y;
      const glCtx = renderer.getContext?.();
      const rt = this.mirror.getRenderTarget();
      if (rt.texture.type === THREE.HalfFloatType && glCtx && !(glCtx.getExtension("EXT_color_buffer_float") || glCtx.getExtension("EXT_color_buffer_half_float"))) {
        rt.texture.type = THREE.UnsignedByteType;
      }
      const width = Math.min(640, Math.max(256, Math.round(dims.x * 0.45)));
      const height = Math.max(144, Math.round((width * dims.y) / Math.max(1, dims.x)));
      rt.setSize(width, height);
      this.texel.set(1 / width, 1 / height);
    }
    this.mirror.getReflectionCamera(camera).layers.set(REFLECTION_LAYER);
    const autoReset = renderer.info.autoReset;
    renderer.info.autoReset = false;
    try {
      this.mirror.onBeforeRender(renderer, scene, camera);
      this.matrix.copy(this.mirror.material.uniforms.textureMatrix.value).multiply(this.inverse);
      this.ready.value = 1;
      this.lastUpdate = now;
    } finally {
      renderer.info.autoReset = autoReset;
    }
  }

  reset() {
    this.lastUpdate = -Infinity;
    this.ready.value = 0;
  }

  dispose() {
    this.mirror.geometry.dispose();
    this.mirror.dispose();
  }
}

/**
 * Interactive 3D shallow-water blood pool mesh + simulation controller.
 * Combines ShallowWater height simulation, FreshBlood diffusion, optional planar reflection,
 * and depth-aware refraction snapshots (compatible with WaterFrame).
 */
export class BloodPool {
  constructor({
    scene,
    renderer = null,
    boundsMin,
    boundsMax,
    height = 0,
    sampleGround,
    cols = null,
    rows = null,
    mobile = false,
    waveTexture = null,
    waterFrame = null,
    reflection = !mobile && !!renderer,
    reflectionScenery = null,
    reflectionCenter = null,
    reflectionRadius = 85,
    getFps = null,
    shaderOptions = {},
    simulationOptions = {},
    freshOptions = {},
    maxDepth = 1.1,
    minDepth = 0.035,
  }) {
    this.scene = scene;
    this.mobile = !!mobile;
    this.waterFrame = waterFrame;
    this.min = new THREE.Vector2(boundsMin[0], boundsMin[1]);
    this.max = new THREE.Vector2(boundsMax[0], boundsMax[1]);
    this.size = this.max.clone().sub(this.min);
    this.height = height;
    this.cols = cols ?? (mobile ? 128 : 192);
    this.rows = rows ?? (mobile ? 96 : 144);
    this.minDepth = minDepth;

    const bytes = new Uint8Array(this.cols * this.rows * 4);
    this.depths = new Float32Array(this.cols * this.rows);
    for (let z = 0; z < this.rows; z++) {
      for (let x = 0; x < this.cols; x++) {
        const wx = this.min.x + (x / (this.cols - 1)) * this.size.x;
        const wz = this.min.y + (z / (this.rows - 1)) * this.size.y;
        const floor = sampleGround ? sampleGround(wx, wz, this.height + 3, 4.2) : { point: { y: this.height - 0.35 }, normal: { y: 1 } };
        const depth = floor && (floor.normal?.y ?? 1) > 0.65 ? this.height - floor.point.y : 0;
        const valid = depth > minDepth && depth < maxDepth;
        const i = z * this.cols + x;
        this.depths[i] = valid ? depth : 0;
        bytes[i * 4] = valid ? Math.round(Math.min(depth, 1) * 255) : 0;
        bytes[i * 4 + 3] = 255;
      }
    }

    this.mask = new THREE.DataTexture(bytes, this.cols, this.rows);
    this.mask.minFilter = this.mask.magFilter = THREE.LinearFilter;
    this.mask.needsUpdate = true;

    this._ownedWave = !waveTexture;
    this.wave = waveTexture || makeProceduralWaveTexture(256);
    this.wave.wrapS = this.wave.wrapT = THREE.RepeatWrapping;
    this.wave.needsUpdate = true;

    const rippleCount = mobile ? 4 : 8;
    this.ripples = Array.from({ length: rippleCount }, () => new THREE.Vector4(0, 0, -100, 0));
    this.time = { value: 0 };
    this.nextRipple = 0;
    this.motion = new WeakMap();
    this.maskSize = new THREE.Vector2(this.cols, this.rows);

    this.reflection =
      reflection && renderer
        ? new PoolReflection(scene, this.height, {
            scenery: reflectionScenery,
            center: reflectionCenter || new THREE.Vector3((this.min.x + this.max.x) / 2, this.height, (this.min.y + this.max.y) / 2),
            radius: reflectionRadius,
            getFps,
          })
        : null;

    this.simulation = new ShallowWater(this.cols, this.rows, this.size.x, this.size.y, this.depths, simulationOptions);
    this.stateTexture = new THREE.DataTexture(this.simulation.pixels, this.cols, this.rows);
    this.stateTexture.minFilter = this.stateTexture.magFilter = THREE.LinearFilter;
    this.stateTexture.needsUpdate = true;

    this.fresh = new FreshBlood(
      this.cols,
      this.rows,
      this.size.x / (this.cols - 1),
      this.size.y / (this.rows - 1),
      this.depths,
      freshOptions,
    );
    this.freshTexture = new THREE.DataTexture(this.fresh.pixels, this.cols, this.rows, THREE.RedFormat);
    this.freshTexture.minFilter = this.freshTexture.magFilter = THREE.LinearFilter;
    this.freshTexture.needsUpdate = true;

    this.nearFar = new THREE.Vector2(0.1, 1000);
    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0.024, 0.0012, 0.00055),
      roughness: 0.1,
      metalness: 0,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      envMapIntensity: 0.4,
    });

    material.onBeforeCompile = (shader) => {
      const refl = this.reflection;
      const frame = this.waterFrame;
      Object.assign(shader.uniforms, {
        poolMask: { value: this.mask },
        poolWave: { value: this.wave },
        poolState: { value: this.stateTexture },
        poolTime: this.time,
        poolFresh: { value: this.freshTexture },
        poolMin: { value: this.min },
        poolSize: { value: this.size },
        poolMaskSize: { value: this.maskSize },
        poolSceneColor: { value: frame?.snapshot?.texture || this.mask },
        poolSceneDepth: { value: frame?.snapshot?.depthTexture || this.mask },
        poolSceneSize: { value: frame?.size || new THREE.Vector2(1, 1) },
        poolSceneReady: frame?.ready || { value: 0 },
        poolNearFar: { value: this.nearFar },
        poolMirror: { value: refl?.mirror.getRenderTarget().texture || this.mask },
        poolMirrorMatrix: { value: refl?.matrix || new THREE.Matrix4() },
        poolMirrorReady: refl?.ready || { value: 0 },
      });
      patchBloodWaterShader(shader, { ...shaderOptions, reflection: !!refl });
    };
    material.customProgramCacheKey = () => `3a-blood-basin-v1-${!!this.reflection}`;

    const geometry = new THREE.PlaneGeometry(this.size.x, this.size.y, this.cols - 1, this.rows - 1);
    geometry.rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = "3a-blood-basin";
    this.mesh.position.set((this.min.x + this.max.x) / 2, this.height, (this.min.y + this.max.y) / 2);
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 2;
    this.mesh.onBeforeRender = (r, s, cam) => {
      this.nearFar.set(cam.near, cam.far);
      this.reflection?.render(r, s, cam);
      this.waterFrame?.capture?.(r, cam);
    };
    scene?.add(this.mesh);
  }

  contains(point) {
    const x = ((point.x - this.min.x) / this.size.x) * (this.cols - 1);
    const z = ((point.z - this.min.y) / this.size.y) * (this.rows - 1);
    if (x < 0 || z < 0 || x > this.cols - 1 || z > this.rows - 1) return false;
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const jx = Math.min(ix + 1, this.cols - 1);
    const jz = Math.min(iz + 1, this.rows - 1);
    const a = THREE.MathUtils.lerp(this.depths[iz * this.cols + ix], this.depths[iz * this.cols + jx], x - ix);
    const b = THREE.MathUtils.lerp(this.depths[jz * this.cols + ix], this.depths[jz * this.cols + jx], x - ix);
    return THREE.MathUtils.lerp(a, b, z - iz) > 0.08;
  }

  surfaceAt(point) {
    return this.contains(point) && point.y < this.height + 0.15 ? this.height : null;
  }

  disturb(point, strength = 0.4) {
    if (!this.contains(point)) return false;
    if (this.ripples.some((r) => this.time.value - r.z < 0.12 && Math.hypot(point.x - r.x, point.z - r.y) < 0.5)) {
      return false;
    }
    this.ripples[this.nextRipple].set(point.x, point.z, this.time.value, Math.min(1, strength));
    this.nextRipple = (this.nextRipple + 1) % this.ripples.length;
    this.simulation.impulse(point.x - this.min.x, point.z - this.min.y, strength, 0.45 + strength * 0.6);
    return true;
  }

  /** Fresh blood landing in the pool: triggers both a ripple and diffusing FreshBlood density. */
  addBlood(amount = 0.3, point, radius = 0.5) {
    if (!point || !this.contains(point)) return false;
    this.disturb(point, 0.3 + amount * 0.6);
    this.fresh.add(point.x - this.min.x, point.z - this.min.y, amount, radius);
    return true;
  }

  /** Tracks moving actors wading through the pool and injects periodic stride impulses. */
  trackActors(actors, dt) {
    if (!(dt > 0) || !actors?.length) return;
    const stride = this.mobile ? 1.1 : 0.7;
    for (let i = 0; i < actors.length; i++) {
      const entry = actors[i];
      const pos = entry?.position || entry?.ch?.position;
      if (!pos) continue;
      const key = entry.key || entry.ch || entry;
      if (entry.mesh || entry.ch?.model) this.reflection?.includeObject(entry.mesh || entry.ch.model);
      let track = this.motion.get(key);
      if (!track) {
        this.motion.set(key, { pos: pos.clone(), distance: 0 });
        continue;
      }
      const dist = Math.hypot(pos.x - track.pos.x, pos.z - track.pos.z);
      track.pos.copy(pos);
      const active = entry.active !== false && entry.grounded !== false;
      if (!active || dist > Math.max(3, 35 * dt) || this.surfaceAt(pos) == null) {
        track.distance = 0;
        continue;
      }
      track.distance += dist;
      if (track.distance >= stride) {
        this.disturb(pos, entry.strength ?? 0.42);
        track.distance %= stride;
      }
    }
  }

  update(dt, actors = null) {
    this.time.value += Math.max(0, dt);
    if (this.simulation.update(dt)) this.stateTexture.needsUpdate = true;
    if (this.fresh.update(dt)) this.freshTexture.needsUpdate = true;
    if (actors) this.trackActors(actors, dt);
  }

  reset() {
    this.time.value = 0;
    this.nextRipple = 0;
    this.motion = new WeakMap();
    this.reflection?.reset();
    for (const r of this.ripples) r.set(0, 0, -100, 0);
    this.simulation.reset();
    this.stateTexture.needsUpdate = true;
    this.fresh.reset();
    this.freshTexture.needsUpdate = true;
  }

  dispose() {
    this.reflection?.dispose();
    this.mask.dispose();
    this.stateTexture.dispose();
    this.freshTexture.dispose();
    if (this._ownedWave) this.wave.dispose();
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

// ============================================================================
// Deferred Dry-Floor Blood Stains (depth-reconstructed instanced box decals)
// ============================================================================
const STAIN_HALF_HEIGHT = 0.35;
const STAIN_MAX_RADIUS = 1.6;
const STAIN_DRY_TIME = 45;
const STAIN_LANDING = 0.25;

const STAIN_VS = /* glsl */ `
attribute vec3 aCenter; attribute vec3 aUp; attribute vec4 aShape;
varying vec3 vCenter, vX, vUp, vZ; varying vec4 vShape;
void main() {
  vec3 up = normalize(aUp);
  vec3 ax = normalize(cross(abs(up.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), up));
  vec3 az = cross(ax, up);
  vX = ax * cos(aShape.y) + az * sin(aShape.y); vZ = cross(vX, up); vUp = up;
  vCenter = aCenter; vShape = aShape;
  vec3 p = aCenter + (vX * position.x + vZ * position.z) * (2.0 * aShape.x) + up * position.y * ${(2 * STAIN_HALF_HEIGHT).toFixed(2)};
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

const STAIN_FS = /* glsl */ `
uniform sampler2D uDepth; uniform vec2 uRes; uniform mat4 uInvProj, uCamWorld; uniform float uTime;
varying vec3 vCenter, vX, vUp, vZ; varying vec4 vShape;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec2 suv = gl_FragCoord.xy / uRes;
  vec4 view = uInvProj * vec4(suv * 2.0 - 1.0, texture2D(uDepth, suv).r * 2.0 - 1.0, 1.0);
  vec3 wp = (uCamWorld * vec4(view.xyz / view.w, 1.0)).xyz;
  vec3 n = cross(dFdx(wp), dFdy(wp));
  vec3 rel = wp - vCenter;
  vec3 q = vec3(dot(rel, vX) / vShape.x, dot(rel, vUp) / ${STAIN_HALF_HEIGHT.toFixed(2)}, dot(rel, vZ) / vShape.x);
  float r = length(q.xz);
  if (abs(q.y) > 1.0 || r > 1.0) discard;
  float facing = smoothstep(0.5, 0.8, abs(dot(normalize(n), vUp)));
  float seed = vShape.z;
  vec2 dir = q.xz / max(r, 1e-4);
  float rim = 0.5 + 0.26 * noise(dir * 1.7 + seed * 7.0) + 0.12 * noise(q.xz * 6.0 + seed * 13.0);
  float body = 1.0 - smoothstep(rim - 0.07, rim, r);
  vec2 g = q.xz * 5.0 + seed * 3.0, cell = floor(g);
  float h = hash(cell + seed), size = 0.1 + h * 0.2;
  float drop = step(0.7, h) * (1.0 - smoothstep(size - 0.05, size, length(fract(g) - 0.5))) * (1.0 - smoothstep(0.75, 1.0, r));
  float age = uTime - vShape.w;
  float cover = max(body, drop) * facing * (1.0 - smoothstep(0.8, 1.0, abs(q.y))) * smoothstep(0.0, 0.15, age);
  float thick = body * (0.45 + 0.55 * noise(q.xz * 3.0 + seed * 5.0));
  vec3 wet = mix(vec3(0.6, 0.1, 0.08), vec3(0.28, 0.025, 0.02), thick);
  vec3 dried = mix(vec3(0.52, 0.24, 0.18), vec3(0.34, 0.13, 0.1), thick);
  gl_FragColor = vec4(mix(vec3(1.0), mix(wet, dried, smoothstep(0.0, ${STAIN_DRY_TIME.toFixed(1)}, age)), cover), 1.0);
}`;

/**
 * Persistent blood stains on dry floors using deferred box decals over a depth snapshot.
 * Blood landing inside an attached `bloodPool` is automatically forwarded to `bloodPool.addBlood()`.
 */
export class DeferredBloodStains {
  constructor({ scene, camera, waterFrame, sampleGround, bloodPool = null, max = 48 }) {
    this.scene = scene;
    this.camera = camera;
    this.waterFrame = waterFrame;
    this.sampleGround = sampleGround;
    this.bloodPool = bloodPool;
    this.max = max;
    this.n = 0;
    this.oldest = 0;
    this.time = { value: 0 };
    this.pending = [];

    const box = new THREE.BoxGeometry(1, 1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = box.index;
    g.setAttribute("position", box.getAttribute("position"));
    const attr = (k) => new THREE.InstancedBufferAttribute(new Float32Array(this.max * k), k);
    g.setAttribute("aCenter", (this.aCenter = attr(3)));
    g.setAttribute("aUp", (this.aUp = attr(3)));
    g.setAttribute("aShape", (this.aShape = attr(4)));
    g.instanceCount = 0;
    this.geo = g;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uDepth: { value: waterFrame.snapshot.depthTexture },
        uRes: { value: waterFrame.size },
        uTime: this.time,
        uInvProj: { value: camera ? camera.projectionMatrixInverse : new THREE.Matrix4() },
        uCamWorld: { value: camera ? camera.matrixWorld : new THREE.Matrix4() },
      },
      vertexShader: STAIN_VS,
      fragmentShader: STAIN_FS,
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.ZeroFactor,
      blendDst: THREE.SrcColorFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.name = "3a-blood-stains";
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.onBeforeRender = (r, _s, cam) => {
      if (!this.waterFrame.ready.value) this.waterFrame.capture?.(r, cam);
      if (cam && !this.camera) {
        this.material.uniforms.uInvProj.value.copy(cam.projectionMatrixInverse);
        this.material.uniforms.uCamWorld.value.copy(cam.matrixWorld);
      }
    };
    scene?.add(this.mesh);
  }

  splatter(point, outward, strength = 1) {
    const d = (0.3 + Math.random() * 0.8) * strength;
    _tmpP.set(point.x + outward.x * d, point.y, point.z + outward.z * d);
    return this.land(_tmpP, (0.3 + Math.random() * 0.15) * strength, 0.25 + 0.3 * strength, STAIN_LANDING, 8);
  }

  land(p, radius, amount, delay = 0, reach = 8) {
    const hit = this.sampleGround ? this.sampleGround(p.x, p.z, p.y + 0.5, reach + 0.5) : null;
    if (!hit) return false;
    this.pending.push({
      at: this.time.value + delay,
      point: hit.point.clone(),
      normal: hit.normal.clone(),
      radius,
      amount,
    });
    return true;
  }

  place(point, normal, radius, amount) {
    const pool = this.bloodPool;
    if (pool?.surfaceAt(point) != null) return pool.addBlood(amount, point, radius * 1.2);
    for (let tries = 0; pool && this._overPool(pool, point, radius); tries++) {
      if (tries === 2) return false;
      radius *= 0.5;
    }
    return this.add(point, normal, radius);
  }

  _overPool(pool, point, radius) {
    for (let a = 0; a < 8; a++) {
      _tmpP.set(
        point.x + Math.cos((a * Math.PI) / 4) * radius * 1.1,
        point.y,
        point.z + Math.sin((a * Math.PI) / 4) * radius * 1.1,
      );
      if (pool.contains(_tmpP)) return true;
    }
    return false;
  }

  add(point, normal, radius) {
    const c = this.aCenter.array;
    const s = this.aShape.array;
    const now = this.time.value;
    for (let i = 0; i < this.n; i++) {
      const r = s[i * 4];
      const dx = c[i * 3] - point.x;
      const dy = c[i * 3 + 1] - point.y;
      const dz = c[i * 3 + 2] - point.z;
      if (dx * dx + dz * dz < (Math.max(r, radius) * 0.6) ** 2 && Math.abs(dy) < STAIN_HALF_HEIGHT) {
        s[i * 4] = Math.min(STAIN_MAX_RADIUS, Math.hypot(r, radius * 0.7));
        s[i * 4 + 3] = Math.max(s[i * 4 + 3], now - (now - s[i * 4 + 3]) * 0.3);
        this.aShape.needsUpdate = true;
        return i;
      }
    }
    let i = this.n;
    if (i < this.max) this.n++;
    else {
      i = this.oldest;
      this.oldest = (this.oldest + 1) % this.max;
    }
    point.toArray(c, i * 3);
    normal.toArray(this.aUp.array, i * 3);
    s[i * 4] = Math.min(STAIN_MAX_RADIUS, radius);
    s[i * 4 + 1] = Math.random() * Math.PI * 2;
    s[i * 4 + 2] = Math.random() * 97;
    s[i * 4 + 3] = now;
    this.aCenter.needsUpdate = this.aUp.needsUpdate = this.aShape.needsUpdate = true;
    this.geo.instanceCount = this.n;
    return i;
  }

  update(dt) {
    this.time.value += Math.max(0, dt);
    if (!this.pending.length) return;
    let keep = 0;
    for (const p of this.pending) {
      if (p.at <= this.time.value) this.place(p.point, p.normal, p.radius, p.amount);
      else this.pending[keep++] = p;
    }
    this.pending.length = keep;
  }

  reset() {
    this.n = 0;
    this.oldest = 0;
    this.time.value = 0;
    this.pending.length = 0;
    this.geo.instanceCount = 0;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.geo.dispose();
    this.material.dispose();
  }
}

// ============================================================================
// Bind-Space Skinned Body Blood (projects impacts onto flesh & fur with drips)
// ============================================================================
const BODY_FRAG_PARS = /* glsl */ `
uniform vec4 uTbA[TB_MAX];
uniform vec4 uTbB[TB_MAX];
uniform vec4 uTbC[TB_MAX];
uniform int uTbCount;
uniform float uTbTime, uTbUnit;
varying vec3 vTbPos, vTbNrm;
float rockWeight = 0.0;
float tbHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float tbNoise(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(tbHash(i), tbHash(i + vec3(1, 0, 0)), f.x), mix(tbHash(i + vec3(0, 1, 0)), tbHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(tbHash(i + vec3(0, 0, 1)), tbHash(i + vec3(1, 0, 1)), f.x), mix(tbHash(i + vec3(0, 1, 1)), tbHash(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
`;

const BODY_FRAG_ALBEDO = /* glsl */ `
float tbMask = 0.0, tbThick = 0.0, tbWet = 0.0;
if (uTbCount > 0) {
  bool tbNear = false;
  for (int i = 0; i < TB_MAX; i++) {
    if (i >= uTbCount) break;
    vec3 d = vTbPos - uTbA[i].xyz; float R = uTbA[i].w * 3.2 + length(uTbC[i].xyz);
    if (dot(d, d) < R * R) { tbNear = true; break; }
  }
  if (tbNear) {
    vec3 nb = normalize(vTbNrm);
    vec3 pm = vTbPos * uTbUnit;
#ifdef TB_CHEAP
    float n = tbNoise(pm * 18.0), n2 = 0.0;
#else
    float n2 = tbNoise(pm * 47.0), n = tbNoise(pm * 15.0) * 0.68 + n2 * 0.32;
#endif
    for (int i = 0; i < TB_MAX; i++) {
      if (i >= uTbCount) break;
      vec4 A = uTbA[i], B = uTbB[i], C = uTbC[i];
      vec3 d = vTbPos - A.xyz;
      float h = dot(d, B.xyz);
      d -= B.xyz * h;
      float r0 = length(d) / A.w;
      float q = r0 + (n - 0.5) * 1.1;
      float m = smoothstep(1.0, 0.9, q);
#ifndef TB_CHEAP
      m = max(m, smoothstep(0.78, 0.84, n2) * step(1.0, q) * smoothstep(1.8, 1.25, r0));
#endif
      float dl = dot(C.xyz, C.xyz), th = clamp((1.0 - q) * 1.6, 0.0, 1.0) * (0.6 + 0.4 * C.w);
      if (dl > 1e-6) {
        float k = clamp(dot(d, C.xyz) / dl, 0.0, 1.0);
        float w = A.w * mix(0.3, 0.07, k) * (0.7 + 0.6 * n);
        float s = smoothstep(1.0, 0.75, length(d - C.xyz * k) / w) * smoothstep(1.0, 0.9, k + n * 0.3);
        m = max(m, s); th = max(th, s * (0.75 - 0.4 * k));
      }
      m *= smoothstep(-0.1, 0.4, dot(nb, B.xyz)) * smoothstep(3.0, 1.8, abs(h) / A.w);
      float wet = 1.0 - smoothstep(2.0, 55.0, uTbTime - B.w);
      tbMask = max(tbMask, m); tbThick = max(tbThick, m * th); tbWet = max(tbWet, m * wet);
    }
    tbWet = tbMask > 0.0 ? tbWet / max(tbMask, 1e-3) : 0.0;
    tbMask *= 1.0 - clamp(rockWeight, 0.0, 1.0);
    vec3 fresh = mix(vec3(0.34, 0.012, 0.014), vec3(0.16, 0.004, 0.005), smoothstep(0.35, 0.9, tbThick));
    vec3 dried = mix(vec3(0.085, 0.02, 0.011), vec3(0.04, 0.01, 0.006), smoothstep(0.35, 0.9, tbThick));
    vec3 film = diffuseColor.rgb * mix(vec3(0.5, 0.1, 0.085), vec3(0.95, 0.13, 0.11), tbWet);
    diffuseColor.rgb = mix(diffuseColor.rgb, mix(film, mix(dried, fresh, tbWet), smoothstep(0.05, 0.45, tbThick)), tbMask);
  }
}
`;

const BODY_FRAG_ROUGH = /* glsl */ `
if (tbMask > 0.0) {
  roughnessFactor = mix(roughnessFactor, mix(0.72, 0.22, tbWet), tbMask * (0.55 + 0.45 * smoothstep(0.0, 0.4, tbThick)));
  metalnessFactor *= 1.0 - tbMask;
}
`;

const BODY_FRAG_NORMAL = /* glsl */ `
if (tbMask > 0.0) normal = normalize(mix(normal, nonPerturbedNormal, tbMask * tbWet * 0.7));
`;

const BODY_FRAG_SPEC = /* glsl */ `
material.specularColor = mix(material.specularColor, vec3(0.02), tbMask);
material.specularColorBlended = mix(material.specularColorBlended, vec3(0.02), tbMask);
`;

const BODY_VERT = /* glsl */ `
#ifdef USE_SKINNING
vTbPos = (bindMatrix * vec4(position, 1.0)).xyz; vTbNrm = mat3(bindMatrix) * normal;
#else
vTbPos = position; vTbNrm = normal;
#endif
`;

const BODY_GROW = 0.3;
const BODY_DRIP_TIME = 1.6;
const BODY_MERGE = 0.8;

/**
 * Persistent blood stains on skinned characters stored in bind-pose skin space.
 * Stains ride every bone blend cleanly, grow & drip downhill along the struck surface, and dry over time.
 */
export class SkinnedBodyBlood {
  constructor(
    modelRoot,
    {
      max = 16,
      mobile = false,
      bodyMaterialPattern = /_Body$/i,
      furMaterialPattern = /hair|fur/i,
      getAttackerPosition = null,
    } = {},
  ) {
    this.root = modelRoot;
    this.max = max;
    this.mobile = !!mobile;
    this.getAttackerPosition = getAttackerPosition;
    this.t = 0;
    this.count = 0;
    this.stains = Array.from({ length: max }, () => ({
      c: new THREE.Vector3(),
      n: new THREE.Vector3(),
      drip: new THREE.Vector3(),
      r: 0,
      rGoal: 0,
      len: 0,
      lenGoal: 0,
      amount: 0,
      birth: 0,
      sample: -1,
    }));
    this.U = {
      uTbA: { value: Array.from({ length: max }, () => new THREE.Vector4()) },
      uTbB: { value: Array.from({ length: max }, () => new THREE.Vector4()) },
      uTbC: { value: Array.from({ length: max }, () => new THREE.Vector4()) },
      uTbCount: { value: 0 },
      uTbTime: { value: 0 },
      uTbUnit: { value: 1 },
    };

    let body = null;
    const mats = new Set();
    modelRoot.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!m?.isMeshStandardMaterial) continue;
        if (bodyMaterialPattern.test(m.name)) {
          body ||= o;
          mats.add(m);
        } else if (furMaterialPattern && furMaterialPattern.test(m.name)) {
          mats.add(m);
        }
      }
    });
    for (const m of mats) this.patch(m);
    this.materials = [...mats].map((m) => m.name);
    if (body?.isSkinnedMesh) this.sample(body);
  }

  sample(mesh) {
    const g = mesh.geometry;
    const P = g.attributes.position;
    const N = g.attributes.normal;
    const SI = g.attributes.skinIndex;
    const SW = g.attributes.skinWeight;
    const stride = Math.max(1, Math.round(P.count / (this.mobile ? 3000 : 6500)));
    const n = Math.ceil(P.count / stride);
    this.mesh = mesh;
    this.ns = n;
    this.stride = stride;
    this.sp = new Float32Array(n * 3);
    this.sn = new Float32Array(n * 3);
    this.si = new Uint16Array(n * 4);
    this.sw = new Float32Array(n * 4);
    const v4 = new THREE.Vector4();
    for (let i = 0, s = 0; s < n; i += stride, s++) {
      _v.fromBufferAttribute(P, i).applyMatrix4(mesh.bindMatrix).toArray(this.sp, s * 3);
      _n.fromBufferAttribute(N, i).transformDirection(mesh.bindMatrix).toArray(this.sn, s * 3);
      v4.fromBufferAttribute(SI, i).toArray(this.si, s * 4);
      v4.fromBufferAttribute(SW, i).toArray(this.sw, s * 4);
    }
    this.bm = new Float32Array(mesh.skeleton.bones.length * 16);
  }

  patch(mat) {
    if (mat.userData.skinnedBodyBlood) return;
    mat.userData.skinnedBodyBlood = true;
    const U = this.U;
    const defs = `#define TB_MAX ${this.max}\n${this.mobile ? "#define TB_CHEAP\n" : ""}`;
    const prev = mat.onBeforeCompile;
    const prevKey = mat.customProgramCacheKey?.bind(mat);
    mat.onBeforeCompile = (sh, r) => {
      prev?.call(mat, sh, r);
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vTbPos, vTbNrm;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\n" + BODY_VERT);
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\n" + defs + BODY_FRAG_PARS)
        .replace("#include <alphamap_fragment>", BODY_FRAG_ALBEDO + "#include <alphamap_fragment>")
        .replace("#include <normal_fragment_begin>", BODY_FRAG_ROUGH + "#include <normal_fragment_begin>")
        .replace("#include <clearcoat_normal_fragment_begin>", BODY_FRAG_NORMAL + "#include <clearcoat_normal_fragment_begin>")
        .replace("#include <lights_fragment_begin>", BODY_FRAG_SPEC + "#include <lights_fragment_begin>");
    };
    mat.customProgramCacheKey = () => (prevKey ? prevKey() : "") + `+3abodyblood-${this.max}${this.mobile ? "m" : ""}`;
    mat.needsUpdate = true;
  }

  hit(worldPoint, strength = 1, attackerPos = null) {
    if (!this.mesh || !worldPoint) return null;
    const s = this.pick(worldPoint, attackerPos || this.getAttackerPosition?.());
    if (s < 0) return null;
    const c = _v.fromArray(this.sp, s * 3);
    const n = _n.fromArray(this.sn, s * 3).normalize();
    const e = _m.elements;
    const bm = this.bm;
    e.fill(0);
    for (let k = 0; k < 4; k++) {
      const w = this.sw[s * 4 + k];
      if (w) for (let j = 0, o = this.si[s * 4 + k] * 16; j < 16; j++) e[j] += w * bm[o + j];
    }
    const scale = Math.max(1e-9, _att.setFromMatrixColumn(_m, 0).length());
    this.U.uTbUnit.value = scale;
    const down = _att.set(0, -1, 0).transformDirection(_mi.copy(_m).invert());
    down.addScaledVector(n, -down.dot(n));
    const slope = down.length();
    const k = Math.min(1.5, Math.max(0.3, strength));
    const r = (0.055 + 0.07 * k + (k > 1 ? 0.09 * (k - 1) : 0)) / scale;

    let best = null;
    let bestD = Infinity;
    for (let i = 0; i < this.count; i++) {
      const st = this.stains[i];
      const d = st.c.distanceTo(c);
      if (d < BODY_MERGE * (st.rGoal + r) && st.n.dot(n) > 0.3 && d < bestD) {
        best = st;
        bestD = d;
      }
    }
    if (best) {
      best.c.lerp(c, 0.25);
      best.rGoal = Math.min(0.3 / scale, Math.max(best.rGoal, r) * (1 + 0.1 * k));
      best.amount = Math.min(1, best.amount + 0.25 * k);
      best.birth = this.t;
      if (slope > 0.35) {
        if (best.lenGoal <= 0) best.drip.copy(down).normalize();
        best.lenGoal = Math.min(best.rGoal * 3, best.lenGoal + r * 0.8 * k);
      }
      this.write(this.stains.indexOf(best));
      return best;
    }

    let slot = this.count;
    if (slot >= this.max) {
      let low = Infinity;
      for (let i = 0; i < this.max; i++) {
        const st = this.stains[i];
        const wet = 1 - Math.min(1, (this.t - st.birth) / 55);
        const score = st.amount + 0.6 * wet;
        if (score < low) {
          low = score;
          slot = i;
        }
      }
    } else {
      this.count++;
    }
    const st = this.stains[slot];
    st.c.copy(c);
    st.n.copy(n);
    st.sample = s;
    st.drip.copy(down).normalize();
    st.rGoal = r;
    st.r = r * 0.45;
    st.lenGoal = slope > 0.35 && (k >= 0.8 || Math.random() < 0.5) ? r * (1.2 + 0.8 * k) * Math.min(1, slope) : 0;
    st.len = 0;
    st.amount = Math.min(1, 0.45 + 0.4 * k);
    st.birth = this.t;
    this.write(slot);
    this.U.uTbCount.value = this.count;
    return st;
  }

  pick(p, attackerPos = null) {
    const sk = this.mesh.skeleton;
    const bm = this.bm;
    this.root.updateMatrixWorld(true);
    for (let b = 0; b < sk.bones.length; b++) {
      _t.multiplyMatrices(sk.bones[b].matrixWorld, sk.boneInverses[b]).toArray(bm, b * 16);
    }
    if (attackerPos) _att.set(attackerPos.x - p.x, attackerPos.y + 1 - p.y, attackerPos.z - p.z).normalize();
    else _att.set(0, 0, 0);
    const { sp, sn, si, sw } = this;
    let best = -1;
    let bestScore = Infinity;
    for (let s = 0; s < this.ns; s++) {
      const px = sp[s * 3], py = sp[s * 3 + 1], pz = sp[s * 3 + 2];
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < 4; k++) {
        const w = sw[s * 4 + k];
        if (!w) continue;
        const o = si[s * 4 + k] * 16;
        x += w * (bm[o] * px + bm[o + 4] * py + bm[o + 8] * pz + bm[o + 12]);
        y += w * (bm[o + 1] * px + bm[o + 5] * py + bm[o + 9] * pz + bm[o + 13]);
        z += w * (bm[o + 2] * px + bm[o + 6] * py + bm[o + 10] * pz + bm[o + 14]);
      }
      const d2 = (x - p.x) ** 2 + (y - p.y) ** 2 + (z - p.z) ** 2;
      if (d2 >= bestScore) continue;
      const nx = sn[s * 3], ny = sn[s * 3 + 1], nz = sn[s * 3 + 2];
      let fx = 0, fy = 0, fz = 0;
      for (let k = 0; k < 4; k++) {
        const w = sw[s * 4 + k];
        if (!w) continue;
        const o = si[s * 4 + k] * 16;
        fx += w * (bm[o] * nx + bm[o + 4] * ny + bm[o + 8] * nz);
        fy += w * (bm[o + 1] * nx + bm[o + 5] * ny + bm[o + 9] * nz);
        fz += w * (bm[o + 2] * nx + bm[o + 6] * ny + bm[o + 10] * nz);
      }
      const score = fx * _att.x + fy * _att.y + fz * _att.z < 0 ? d2 * 2.56 : d2;
      if (score < bestScore) {
        bestScore = score;
        best = s;
      }
    }
    return best;
  }

  write(i) {
    const st = this.stains[i];
    const U = this.U;
    U.uTbA.value[i].set(st.c.x, st.c.y, st.c.z, st.r);
    U.uTbB.value[i].set(st.n.x, st.n.y, st.n.z, st.birth);
    U.uTbC.value[i].set(st.drip.x * st.len, st.drip.y * st.len, st.drip.z * st.len, st.amount);
  }

  update(dt) {
    this.t += dt;
    this.U.uTbTime.value = this.t;
    for (let i = 0; i < this.count; i++) {
      const st = this.stains[i];
      if (st.r >= st.rGoal && st.len >= st.lenGoal) continue;
      st.r = Math.min(st.rGoal, st.r + ((st.rGoal * 0.55) / BODY_GROW) * dt);
      st.len = Math.min(st.lenGoal, st.len + (Math.max(st.lenGoal, 1e-3) / BODY_DRIP_TIME) * dt);
      this.write(i);
    }
  }

  reset() {
    this.count = 0;
    this.t = 0;
    this.U.uTbCount.value = 0;
    this.U.uTbTime.value = 0;
  }
}
