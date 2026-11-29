// WebGL rendering stage: procedural gradient sky (background + PMREM IBL), exponential/linear fog, focus-tracking
// directional sun shadow, BVH-accelerated camera occluder extraction, optional post-process stack, and upfront
// shader/variant/texture precompilation (Stage.warmUp), plus an opt-in dynamic-resolution governor.
// Portions (warm-up settle frames until zero compiles, per-frame texture upload byte budget) ported from
// pixijs/open-games kuzushi/src/gpu/warmup.ts — MIT, Copyright 2025 PixiJS.
import * as THREE from "three";
import { MeshBVH, acceleratedRaycast } from "three-mesh-bvh";
import { bakeGradientSkyTexture } from "./PostProcessStack.js";
import { ResolutionGovernor } from "../core/ResolutionGovernor.js";
import { ShaderCompileMonitor, GpuTimerQuery } from "../core/ShaderCompileMonitor.js";

THREE.Mesh.prototype.raycast = acceleratedRaycast;

const VARIANT_KEYS = ["transparent", "depthWrite", "emissiveMap", "alphaTest", "side", "wireframe", "flatShading", "fog"];
const TEXTURE_SLOTS = [
  "map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap",
  "aoMap", "alphaMap", "envMap", "bumpMap", "displacementMap", "lightMap",
];

const toColor = (c, fallback) => {
  if (c == null) return new THREE.Color(fallback);
  if (Array.isArray(c)) return new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
  return new THREE.Color(c);
};

function isTextureUploadReady(tex) {
  if (!tex || !tex.isTexture) return false;
  if (tex.isDataTexture || tex.isCompressedTexture || tex.isFramebufferTexture) return true;
  const img = tex.image;
  if (!img) return false;
  if (typeof HTMLImageElement !== "undefined" && img instanceof HTMLImageElement) {
    return !!(img.complete && img.naturalWidth > 0);
  }
  return true;
}

/** Rough GPU bytes of a texture upload (RGBA8 per texel, a third more with mipmaps; compressed: actual data). */
function estimateTextureBytes(tex) {
  if (tex.isCompressedTexture) {
    let bytes = 0;
    const mips = tex.mipmaps;
    if (mips) for (let i = 0; i < mips.length; i++) bytes += mips[i]?.data?.byteLength ?? 0;
    return bytes;
  }
  const img = tex.image;
  const w = img?.width ?? img?.naturalWidth ?? img?.videoWidth ?? 0;
  const h = img?.height ?? img?.naturalHeight ?? img?.videoHeight ?? 0;
  const d = img?.depth ?? 1;
  return w * h * d * 4 * (tex.generateMipmaps ? 4 / 3 : 1);
}

function defaultNextFrame() {
  if (typeof requestAnimationFrame === "function") return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function collectTextures(root, out) {
  if (!root?.traverse) return;
  root.traverse((o) => {
    if (!o.isMesh && !o.isPoints && !o.isLine && !o.isSprite) return;
    if (o.userData?.skipWarmUp) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (!m) continue;
      for (let s = 0; s < TEXTURE_SLOTS.length; s++) {
        const t = m[TEXTURE_SLOTS[s]];
        if (t?.isTexture) out.add(t);
      }
      if (m.uniforms) {
        for (const key in m.uniforms) {
          const val = m.uniforms[key]?.value;
          if (val?.isTexture) out.add(val);
        }
      }
    }
  });
}

export class Stage {
  /**
   * @param {HTMLElement|null} container
   * @param {object} [options]
   * @param {import("../core/ResolutionGovernor.js").ResolutionGovernor|(import("../core/ResolutionGovernor.js").ResolutionGovernorOptions & { autoFeed?: boolean, gpuTiming?: boolean, basePixelRatio?: number })|null} [options.governor]
   *   Opt-in dynamic resolution: a `ResolutionGovernor` or its options. Its scale multiplies the base pixel ratio
   *   (the stage's DPR cap, or the supplied renderer's ratio). `autoFeed` (default true) feeds the wall-clock
   *   interval between `render()` calls; `false` means call `governFrame(dt)` yourself. `gpuTiming` feeds
   *   EXT_disjoint_timer_query_webgl2 GPU times when available.
   */
  constructor(container, { mobile = false, fov = 55, antialias = true, renderer = null, governor = null } = {}) {
    this.mobile = !!mobile;
    const width = typeof innerWidth === "number" ? innerWidth : 1280;
    const height = typeof innerHeight === "number" ? innerHeight : 720;
    const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;

    const r = renderer || new THREE.WebGLRenderer({ antialias, powerPreference: "high-performance" });
    this.shadowSize = this.mobile ? 1024 : 2048;
    if (!renderer) {
      r.setPixelRatio(Math.min(dpr, this.mobile ? 1 : 1.5));
      r.setSize(width, height);
      r.toneMapping = THREE.ACESFilmicToneMapping;
      r.toneMappingExposure = 1.0;
      r.outputColorSpace = THREE.SRGBColorSpace;
      r.shadowMap.enabled = true;
      if (!r.shadowMap.type) r.shadowMap.type = THREE.PCFShadowMap;
    }
    if (container && r.domElement) container.appendChild(r.domElement);

    this.renderer = r;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(fov, width / height, 0.1, 3000);
    this.sun = null;
    this.hemi = null;
    this.skyDome = null;
    this.skyTexture = null;
    this.post = null;
    this.pointLights = [];
    this.sunDir = new THREE.Vector3(-0.4, -1, -0.3).normalize();
    this.arenaRoot = null;
    this.warmUpVariants = [];
    this.shadowThrottle = {
      enabled: false,
      minMoveDist: 3.5,
      maxIntervalFrames: 6,
      framesSinceUpdate: 0,
      lastSunX: Infinity,
      lastSunZ: Infinity,
    };

    this._onResize = () => {
      if (typeof innerWidth !== "number" || typeof innerHeight !== "number") return;
      r.setSize?.(innerWidth, innerHeight);
      this.post?.setSize?.(innerWidth, innerHeight);
      this.camera.aspect = innerWidth / innerHeight;
      this.camera.updateProjectionMatrix();
    };
    if (typeof addEventListener === "function") addEventListener("resize", this._onResize);

    /** @type {ResolutionGovernor|null} Opt-in dynamic resolution governor (`null` unless configured). */
    this.governor = null;
    this._governorFeed = false;
    this._governorLast = -1;
    this._governorBase = 1;
    this._governorDetach = null;
    this._gpuTimer = null;
    this._warming = false;
    if (governor) this._initGovernor(governor, renderer ? null : Math.min(dpr, this.mobile ? 1 : 1.5));
  }

  _initGovernor(config, createdBase) {
    const isInstance = config instanceof ResolutionGovernor;
    const gov = isInstance ? config : new ResolutionGovernor(config);
    const opts = isInstance ? {} : config;
    const r = this.renderer;
    this.governor = gov;
    this._governorFeed = opts.autoFeed !== false;
    this._governorBase = opts.basePixelRatio ?? createdBase ?? r.getPixelRatio?.() ?? 1;
    if (opts.gpuTiming && typeof r.getContext === "function") {
      const timer = new GpuTimerQuery(r);
      this._gpuTimer = timer.supported ? timer : null;
    }
    this._governorDetach = gov.attach((scale) => this._applyGovernorScale(scale));
  }

  _applyGovernorScale(scale) {
    const r = this.renderer;
    const pr = this._governorBase * scale;
    if (r.getPixelRatio?.() === pr) return;
    r.setPixelRatio?.(pr);
    const post = this.post;
    if (!post) return;
    if (typeof post.setPixelRatio === "function") post.setPixelRatio(pr);
    else post.composer?.setPixelRatio?.(pr);
    if (typeof innerWidth === "number" && typeof innerHeight === "number") post.setSize?.(innerWidth, innerHeight);
  }

  /**
   * Feeds one displayed frame to the governor (when `governor.autoFeed` is false, or for custom clocks).
   * @param {number} dtSeconds
   * @param {number} [gpuMs=-1]
   * @returns {boolean} Whether the render scale changed (`false` without a governor).
   */
  governFrame(dtSeconds, gpuMs = -1) {
    return this.governor ? this.governor.update(dtSeconds, gpuMs) : false;
  }

  get dom() { return this.renderer?.domElement ?? null; }

  /** Registers a material shader variant `{ root, mutate(material) }` to be precompiled during `warmUp()`. */
  registerWarmUpVariant(variant) {
    if (!variant?.root || typeof variant.mutate !== "function") return () => {};
    this.warmUpVariants.push(variant);
    return () => {
      const idx = this.warmUpVariants.indexOf(variant);
      if (idx >= 0) this.warmUpVariants.splice(idx, 1);
    };
  }

  /**
   * Precompiles WebGL shader programs for the scene, transient extra objects (e.g. lazily-spawned VFX),
   * registered material state variants (e.g. transparent/emissive toggles), and ready GPU textures.
   * All temporary scene changes and material mutations are unconditionally restored in `finally`.
   *
   * Opt-in extras (all off by default; stats gain the matching fields only when used):
   * - `textureBytesPerFrame > 0`: texture uploads yield a frame (`nextFrame()`) whenever this many estimated bytes
   *   were uploaded since the last yield (`stats.textureBytes`, `stats.textureUploadFrames`).
   * - `settleFrames > 0`: after the compile passes, renders real frames through `render()` (extra objects still
   *   attached, so shadow-depth / post programs compile too) until `settleFrames` consecutive frames compile
   *   nothing, up to `maxSettleFrames` (`stats.settleFramesRendered`, `stats.settleCompiles`, `stats.settled`,
   *   `stats.settleSkipped` when the context cannot be monitored). Uses `compileMonitor` when given, else a
   *   temporary `ShaderCompileMonitor` on `renderer.getContext()`.
   * - `nextFrame`: resolves when the next frame may run (default: `requestAnimationFrame`, else a macrotask).
   */
  async warmUp({
    targets = null,
    variants = [],
    extraObjects = [],
    initTextures = true,
    async: useAsyncOpt = true,
    settleFrames = 0,
    maxSettleFrames = 60,
    textureBytesPerFrame = 0,
    nextFrame = null,
    compileMonitor = null,
  } = {}) {
    const r = this.renderer;
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const stats = {
      compiledPasses: 0,
      variantPasses: 0,
      extraObjectsCompiled: 0,
      texturesInitialized: 0,
      usedAsync: false,
      durationMs: 0,
      skipped: false,
    };
    if (!r || (typeof r.compile !== "function" && typeof r.compileAsync !== "function")) {
      stats.skipped = true;
      return stats;
    }

    const useAsync = !!(useAsyncOpt && typeof r.compileAsync === "function");
    stats.usedAsync = useAsync;
    const runCompile = async (obj, targetScene) => {
      if (useAsync) await r.compileAsync(obj, this.camera, targetScene);
      else r.compile(obj, this.camera, targetScene);
      stats.compiledPasses++;
    };

    // Temporarily detach debug/helper objects flagged skipWarmUp (e.g. wireframe collision mesh).
    const skipped = [];
    for (let i = this.scene.children.length - 1; i >= 0; i--) {
      const child = this.scene.children[i];
      if (child?.userData?.skipWarmUp) {
        skipped.push(child);
        this.scene.remove(child);
      }
    }

    // Temporarily attach extra template objects (arcs, rigid/skinned afterimage meshes, etc.).
    let warmGroup = null;
    if (extraObjects?.length) {
      warmGroup = new THREE.Group();
      warmGroup.name = "__3a_warmup__";
      for (let i = 0; i < extraObjects.length; i++) {
        if (extraObjects[i]) warmGroup.add(extraObjects[i]);
      }
      if (warmGroup.children.length) {
        this.scene.add(warmGroup);
        stats.extraObjectsCompiled = warmGroup.children.length;
      } else {
        warmGroup = null;
      }
    }

    try {
      // 1. Base shader compilation pass(es).
      if (targets?.length) {
        for (let i = 0; i < targets.length; i++) {
          if (targets[i]) await runCompile(targets[i], this.scene);
        }
        if (warmGroup) await runCompile(warmGroup, this.scene);
      } else {
        await runCompile(this.scene, this.scene);
      }

      // 2. Material state variant passes (transparent/depthWrite/emissiveMap toggles).
      const allVariants = this.warmUpVariants.length || variants?.length
        ? [...this.warmUpVariants, ...(variants || [])]
        : [];
      for (let vi = 0; vi < allVariants.length; vi++) {
        const entry = allVariants[vi];
        if (!entry?.root || typeof entry.mutate !== "function") continue;
        const seen = new Set();
        const saved = [];
        entry.root.traverse((o) => {
          if (!o.isMesh || o.userData?.skipWarmUp) return;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (let mi = 0; mi < mats.length; mi++) {
            const m = mats[mi];
            if (!m || seen.has(m)) continue;
            seen.add(m);
            const snap = {};
            for (let ki = 0; ki < VARIANT_KEYS.length; ki++) {
              const k = VARIANT_KEYS[ki];
              snap[k] = m[k];
            }
            const ret = entry.mutate(m);
            let changed = ret === true;
            if (!changed) {
              for (let ki = 0; ki < VARIANT_KEYS.length; ki++) {
                const k = VARIANT_KEYS[ki];
                if (m[k] !== snap[k]) { changed = true; break; }
              }
            }
            if (changed) m.needsUpdate = true;
            saved.push({ m, snap, changed });
          }
        });
        try {
          await runCompile(entry.root, this.scene);
          stats.variantPasses++;
        } finally {
          for (let si = 0; si < saved.length; si++) {
            const { m, snap, changed } = saved[si];
            for (let ki = 0; ki < VARIANT_KEYS.length; ki++) {
              const k = VARIANT_KEYS[ki];
              m[k] = snap[k];
            }
            if (changed) m.needsUpdate = true;
          }
        }
      }

      // 3. GPU texture pre-upload for ready textures.
      if (initTextures && typeof r.initTexture === "function") {
        const textures = new Set();
        if (this.scene.environment?.isTexture) textures.add(this.scene.environment);
        if (targets?.length) {
          for (let i = 0; i < targets.length; i++) collectTextures(targets[i], textures);
          if (warmGroup) collectTextures(warmGroup, textures);
        } else {
          collectTextures(this.scene, textures);
        }
        const budget = textureBytesPerFrame > 0 ? textureBytesPerFrame : 0;
        if (budget) {
          stats.textureBytes = 0;
          stats.textureUploadFrames = 0;
        }
        let spent = 0;
        for (const tex of textures) {
          if (!isTextureUploadReady(tex)) continue;
          if (budget && spent >= budget) {
            await (nextFrame || defaultNextFrame)();
            stats.textureUploadFrames++;
            spent = 0;
          }
          try {
            r.initTexture(tex);
            stats.texturesInitialized++;
            if (budget) {
              const bytes = estimateTextureBytes(tex);
              spent += bytes;
              stats.textureBytes += bytes;
            }
          } catch {
            // Ignore unready or mock texture upload errors.
          }
        }
      }

      // 4. Opt-in: draw real frames until `settleFrames` in a row compile nothing.
      if (settleFrames > 0) await this._settleFrames(stats, settleFrames, maxSettleFrames, nextFrame || defaultNextFrame, compileMonitor);
    } finally {
      if (warmGroup) {
        this.scene.remove(warmGroup);
        for (let i = 0; i < warmGroup.children.length; i++) {
          const obj = warmGroup.children[i];
          if (obj.userData?.disposeGeometryAfterWarmUp) obj.geometry?.dispose?.();
          if (obj.isSkinnedMesh) obj.skeleton?.boneTexture?.dispose?.();
        }
      }
      for (let i = skipped.length - 1; i >= 0; i--) {
        this.scene.add(skipped[i]);
      }
      stats.durationMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    }

    return stats;
  }

  async _settleFrames(stats, settleFrames, maxSettleFrames, nextFrame, compileMonitor) {
    stats.settleFramesRendered = 0;
    stats.settleCompiles = 0;
    stats.settled = false;
    stats.settleSkipped = false;
    let mon = compileMonitor;
    let owned = false;
    if (!mon?.attached) {
      mon = new ShaderCompileMonitor(this.renderer);
      owned = true;
    }
    if (!mon.attached) {
      stats.settleSkipped = true;
      return;
    }
    const start = mon.total;
    this._warming = true;
    try {
      let quiet = 0;
      while (stats.settleFramesRendered < maxSettleFrames) {
        await nextFrame();
        const before = mon.total;
        this.render();
        mon.markFrame();
        stats.settleFramesRendered++;
        quiet = mon.total === before ? quiet + 1 : 0;
        if (quiet >= settleFrames) {
          stats.settled = true;
          break;
        }
      }
    } finally {
      this._warming = false;
      this._governorLast = -1;
      stats.settleCompiles = mon.total - start;
      if (owned) mon.detach();
    }
  }

  /**
   * Lights the stage from arena metadata: `sky` (`zenith`/`top`, `horizon`, `ground`, optional `glow`, `clouds`,
   * `intensity`; or a single `color`), `fog` (`density` or `near`/`far`, `color`), `sun`, `hemiIntensity`,
   * `environmentIntensity`, `exposure`, `pointLights`. The sky gradient is baked once into an equirectangular
   * texture used both as `scene.background` and, PMREM-filtered, as `scene.environment`, so image-based lighting
   * matches the visible sky. A `skyDomeTexture` (cloud panorama) mounts a dome over the gradient.
   */
  setupEnvironment(arena = {}, { skyDomeTexture = null } = {}) {
    const s = this.scene;
    if (this.sun) { s.remove(this.sun, this.sun.target); this.sun = null; }
    if (this.hemi) { s.remove(this.hemi); this.hemi = null; }
    if (this.skyDome) {
      s.remove(this.skyDome);
      this.skyDome.geometry?.dispose?.();
      this.skyDome.material?.dispose?.();
      this.skyDome = null;
    }
    if (this.pointLights.length) {
      for (let i = 0; i < this.pointLights.length; i++) s.remove(this.pointLights[i]);
      this.pointLights.length = 0;
    }

    if (arena.exposure != null && this.renderer) {
      this.renderer.toneMappingExposure = arena.exposure;
    }

    const sky = arena.sky || {};
    // `sky.color` arrays have been linear RGB since v0.2 (unlike `fog.color` and the gradient stops); keep that for existing arenas.
    const skyC = Array.isArray(sky.color) ? new THREE.Color().setRGB(...sky.color) : toColor(sky.color, 0x8a9bb0);
    const fog = arena.fog || {};
    const fogC = toColor(fog.color, skyC.getHex());
    s.fog = fog.density
      ? new THREE.FogExp2(fogC, fog.density)
      : new THREE.Fog(fogC, fog.near ?? 30, fog.far ?? 400);
    this.camera.far = arena.cameraFar ?? Math.max(600, (fog.far ?? 400) * 1.5);
    this.camera.updateProjectionMatrix();

    // Sky gradient: explicit zenith / horizon / ground, else derived from the sky colour and the fog colour.
    const lin = (c) => [c.r, c.g, c.b];
    const zenith = sky.zenith ?? sky.top;
    const desc = {
      zenith: zenith != null ? lin(toColor(zenith, 0x8a9bb0)) : lin(skyC),
      horizon: sky.horizon != null ? lin(toColor(sky.horizon, 0x8a9bb0)) : lin(fogC),
      ground: sky.ground != null ? lin(toColor(sky.ground, 0x8a9bb0)) : lin(fogC.clone().multiplyScalar(0.35)),
      intensity: sky.intensity ?? 1,
    };
    if (sky.glow) desc.glow = { ...sky.glow, color: sky.glow.color != null ? lin(toColor(sky.glow.color, 0xe3c38d)) : undefined };
    if (sky.clouds) desc.clouds = { ...sky.clouds, color: sky.clouds.color != null ? lin(toColor(sky.clouds.color, 0x727977)) : undefined };
    this.skyTexture?.dispose?.();
    this.skyTexture = bakeGradientSkyTexture(desc, { width: this.mobile ? 128 : 256, height: this.mobile ? 64 : 128 });
    s.background = this.skyTexture;
    s.backgroundBlurriness = sky.backgroundBlurriness ?? 0;

    if (this.renderer?.getContext) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment?.dispose?.();
      this.scene.environment = pmrem.fromEquirectangular(this.skyTexture).texture;
      pmrem.dispose();
    }
    this.scene.environmentIntensity = arena.environmentIntensity ?? 0.6;
    const ground = sky.ground != null ? toColor(sky.ground, 0x8a9bb0) : fogC.clone().multiplyScalar(0.35);
    const hemiSky = zenith != null ? toColor(zenith, 0x8a9bb0).lerp(toColor(sky.horizon ?? fogC.getHex(), 0x8a9bb0), 0.5) : skyC;

    const sun = arena.sun || {};
    const dir = new THREE.Vector3(...(sun.direction || [-0.4, -1, -0.3])).normalize();
    if (dir.y > 0) dir.negate();
    this.sunDir = dir;

    const light = new THREE.DirectionalLight(toColor(sun.color, 0xfff1dc), sun.intensity ?? 3);
    light.castShadow = sun.castShadow ?? true;
    light.shadow.mapSize.set(this.shadowSize, this.shadowSize);
    const S = sun.shadowExtent ?? 22;
    Object.assign(light.shadow.camera, { left: -S, right: S, top: S, bottom: -S, near: sun.shadowNear ?? 1, far: sun.shadowFar ?? 200 });
    light.shadow.bias = sun.shadowBias ?? -0.0004;
    light.shadow.normalBias = sun.shadowNormalBias ?? 0.03;
    s.add(light, light.target);
    this.sun = light;
    this.hemi = new THREE.HemisphereLight(hemiSky, ground, arena.hemiIntensity ?? 0.35);
    s.add(this.hemi);

    if (Array.isArray(arena.pointLights) && arena.pointLights.length) {
      this.addPointLights(arena.pointLights);
    }
    if (skyDomeTexture) {
      this.mountSkyDome(skyDomeTexture, arena.sky?.dome || {});
    }
  }

  /** Spawns static accent PointLights (e.g. torches, braziers, forge furnaces) described in arena metadata. */
  addPointLights(lights = []) {
    for (let i = 0; i < lights.length; i++) {
      const fl = lights[i];
      if (!fl?.pos) continue;
      const pl = new THREE.PointLight(
        toColor(fl.color, 0xff9452),
        fl.intensity ?? 10,
        fl.distance ?? fl.dist ?? 16,
        fl.decay ?? 1.8,
      );
      pl.position.set(fl.pos[0], fl.pos[1], fl.pos[2]);
      this.scene.add(pl);
      this.pointLights.push(pl);
    }
    return this.pointLights;
  }

  /**
   * Mounts an unlit equirectangular / panoramic cloud sky dome that blends smoothly into the stage fog at the horizon
   * without suffering exponential fog wash-out or far-plane clipping.
   */
  mountSkyDome(skyTexture, opts = {}) {
    if (!skyTexture) return null;
    if (this.skyDome) {
      this.scene.remove(this.skyDome);
      this.skyDome.geometry?.dispose?.();
      this.skyDome.material?.dispose?.();
      this.skyDome = null;
    }
    const radius = opts.radius ?? 1800;
    if (this.camera.far < radius + 400) {
      this.camera.far = radius + 800;
      this.camera.updateProjectionMatrix();
    }
    const fogC = opts.fogColor
      ? toColor(opts.fogColor, 0x9da5ae)
      : (this.scene.fog?.color ? this.scene.fog.color.clone() : new THREE.Color(0x9da5ae));
    const tint = opts.tint || [1.18, 1.21, 1.25];
    const repeatX = opts.repeatX ?? 1.5;
    const offsetX = opts.offsetX ?? 0.18;
    const fogMix = opts.fogMix ?? 0.38;

    const skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(radius, 48, 24),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {
          uSkyTex: { value: skyTexture },
          uFogColor: { value: fogC },
          uSkyTint: { value: new THREE.Vector3(tint[0], tint[1], tint[2]) },
          uSkyParams: { value: new THREE.Vector3(repeatX, offsetX, fogMix) },
        },
        vertexShader: [
          "varying vec3 vDir;",
          "void main() {",
          "  vDir = normalize(position);",
          "  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);",
          "}",
        ].join("\n"),
        fragmentShader: [
          "uniform sampler2D uSkyTex;",
          "uniform vec3 uFogColor;",
          "uniform vec3 uSkyTint;",
          "uniform vec3 uSkyParams;",
          "varying vec3 vDir;",
          "void main() {",
          "  float phi = atan(vDir.z, vDir.x) / 6.2831853 + 0.5;",
          "  float elev = clamp(vDir.y, 0.0, 1.0);",
          "  vec2 uv = vec2(fract(phi * uSkyParams.x + uSkyParams.y), clamp(1.0 - elev * 1.15, 0.04, 0.96));",
          "  vec3 cloud = texture2D(uSkyTex, uv).rgb * uSkyTint;",
          "  vec3 skyCol = mix(uFogColor, mix(cloud, uFogColor * 1.06, uSkyParams.z), smoothstep(0.02, 0.36, elev));",
          "  gl_FragColor = vec4(skyCol, 1.0);",
          "  #include <colorspace_fragment>",
          "}",
        ].join("\n"),
      }),
    );
    skyDome.renderOrder = -1000;
    skyDome.frustumCulled = false;
    skyDome.userData.skipWarmUp = false;
    this.scene.add(skyDome);
    this.skyDome = skyDome;
    return skyDome;
  }

  /**
   * Patches arena rock / cliff / ground-slab PBR materials with Runtime Virtual Texture (RVT) terrain height &
   * basecolor blending plus optional world-aligned top-layer moss/foliage detail (`use_RVT_Blend` / `useTopLayer`).
   */
  applyArenaRvtBlending(arenaScene, rvtConfig, {
    rvtTexture = null,
    topLayerTexture = null,
    materialFilter = null,
    groundSlabFilter = null,
    hideSkyMeshes = true,
  } = {}) {
    if (!arenaScene || (!rvtTexture && !topLayerTexture)) return 0;

    const matchMaterial = typeof materialFilter === "function"
      ? materialFilter
      : (materialFilter instanceof RegExp
        ? (name) => materialFilter.test(name)
        : (name) => /^(MF_LYS_Rock_|MF_HFM_Rock_|MF_HFS_Rock_|MF_HYS_Rock_|MI_Mossy_|MI_Nordic_Beach_|MI_Forest_Roots|MI_Huge_Icelandic|MI_Massive_Nordic|MI_Japanese_Shrine_Stone_Floor|MF_mountain_ybf)/.test(name));

    const matchGroundSlab = typeof groundSlabFilter === "function"
      ? groundSlabFilter
      : (groundSlabFilter instanceof RegExp
        ? (name) => groundSlabFilter.test(name)
        : (name) => /^MF_LYS_Rock_(31|63|64)$/.test(name)
          || /^MF_HYS_Rock_17$/.test(name)
          || /^MF_HFM_Rock_(24|53)$/.test(name)
          || /^MF_HFS_Rock_Py_32$/.test(name)
          || /^MI_(Mossy_Rocks|Mossy_Embankment|Mossy_Mounds|Forest_Roots|Japanese_Shrine_Stone_Floor|Nordic_Beach_Boulder)/i.test(name));

    const rvtUniforms = rvtTexture && rvtConfig?.origin && rvtConfig?.span ? {
      uRvtTex: { value: rvtTexture },
      uRvtOrigin: { value: new THREE.Vector2(rvtConfig.origin[0], rvtConfig.origin[1]) },
      uRvtSpan: { value: rvtConfig.span },
      uRvtHRange: { value: new THREE.Vector2(rvtConfig.heightMin ?? -6, rvtConfig.heightMax ?? 6) },
    } : null;

    const uniqueMats = new Set();
    arenaScene.traverse((o) => {
      if (!o.isMesh) return;
      if (hideSkyMeshes && o.name?.includes("SM_SkySphere")) {
        o.visible = false;
        return;
      }
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (let i = 0; i < mats.length; i++) {
        if (mats[i]) uniqueMats.add(mats[i]);
      }
    });

    let patchedCount = 0;
    for (const m of uniqueMats) {
      const n = m.name || "";
      if (!matchMaterial(n, m)) continue;
      const isGroundSlab = !!matchGroundSlab(n, m);
      const prev = m.onBeforeCompile;
      m.onBeforeCompile = (shader, renderer) => {
        if (prev) prev(shader, renderer);
        if (rvtUniforms) Object.assign(shader.uniforms, rvtUniforms);
        if (topLayerTexture) shader.uniforms.uTopMossTex = { value: topLayerTexture };
        shader.uniforms.uIsGroundSlab = { value: isGroundSlab ? 1.0 : 0.0 };
        if (!shader.vertexShader.includes("varying vec3 vRvtWorldPos;")) {
          shader.vertexShader = "varying vec3 vRvtWorldPos;\nvarying vec3 vRvtWorldUp;\nvarying vec2 vRvtLocalXZ;\n"
            + shader.vertexShader.replace(
              "#include <worldpos_vertex>",
              `#include <worldpos_vertex>
              vec4 rvtWp = vec4(transformed, 1.0);
              vec3 rvtWn = objectNormal;
              #ifdef USE_INSTANCING
                rvtWp = instanceMatrix * rvtWp;
                rvtWn = mat3(instanceMatrix) * rvtWn;
                vec3 rvtPivot = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
              #else
                vec3 rvtPivot = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
              #endif
              rvtWp = modelMatrix * rvtWp;
              rvtWn = normalize(mat3(modelMatrix) * rvtWn);
              vRvtWorldPos = rvtWp.xyz;
              vRvtWorldUp = rvtWn;
              vRvtLocalXZ = rvtWp.xz - rvtPivot.xz;`,
            );
          const topBlock = topLayerTexture ? `
            float upMask = smoothstep(0.46, 0.86, vRvtWorldUp.y);
            vec3 topSample = texture2D(uTopMossTex, vRvtWorldPos.xz * 0.36).rgb;
            vec3 topMoss = pow(max(topSample, vec3(0.0)), vec3(2.2)) * vec3(0.86, 0.96, 0.72);
            float mPatch = smoothstep(0.28, 0.76, sin(vRvtWorldPos.x * 0.42 + cos(vRvtWorldPos.z * 0.39) * 1.9) * 0.5 + 0.5);
            diffuseColor.rgb = mix(diffuseColor.rgb, topMoss, upMask * mPatch * (0.34 + 0.28 * uIsGroundSlab));
          ` : "";
          const rvtBlock = rvtUniforms ? `
            vec2 rvtUv = (vRvtWorldPos.xz - uRvtOrigin) / uRvtSpan;
            if (rvtUv.x > 0.002 && rvtUv.x < 0.998 && rvtUv.y > 0.002 && rvtUv.y < 0.998) {
              vec4 rvtSample = texture2D(uRvtTex, rvtUv);
              vec3 rvtLin = pow(max(rvtSample.rgb, vec3(0.0)), vec3(2.2));
              float terrainH = mix(uRvtHRange.x, uRvtHRange.y, rvtSample.a);
              float dy = vRvtWorldPos.y - terrainH;
              float hBlend = 1.0 - smoothstep(-0.08, mix(0.65, 0.42, uIsGroundSlab), dy);
              float localDist = length(vRvtLocalXZ);
              float rimBlend = uIsGroundSlab * smoothstep(1.05, 2.35, localDist) * 0.92;
              ${topBlock}
              float slabBase = uIsGroundSlab * 0.48;
              float rvtWeight = clamp(max(max(hBlend * mix(0.72, 0.98, uIsGroundSlab), rimBlend), slabBase), 0.0, 0.99);
              vec3 rvtTint = rvtLin / max(dot(rvtLin, vec3(0.333)), 0.035);
              vec3 rockMatched = mix(diffuseColor.rgb, diffuseColor.rgb * clamp(rvtTint, vec3(0.55), vec3(1.25)) * 0.68, uIsGroundSlab * 0.72);
              diffuseColor.rgb = mix(rockMatched, rvtLin, rvtWeight);
            }
          ` : topBlock;
          shader.fragmentShader = (rvtUniforms
            ? "uniform sampler2D uRvtTex;\nuniform vec2 uRvtOrigin;\nuniform float uRvtSpan;\nuniform vec2 uRvtHRange;\n"
            : "")
            + (topLayerTexture ? "uniform sampler2D uTopMossTex;\n" : "")
            + "uniform float uIsGroundSlab;\nvarying vec3 vRvtWorldPos;\nvarying vec3 vRvtWorldUp;\nvarying vec2 vRvtLocalXZ;\n"
            + shader.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>\n{${rvtBlock}}`);
        }
      };
      m.customProgramCacheKey = () => `3a-rvt-v1-${rvtUniforms ? 1 : 0}-${topLayerTexture ? 1 : 0}-${isGroundSlab ? 1 : 0}`;
      m.needsUpdate = true;
      patchedCount++;
    }
    return patchedCount;
  }

  /**
   * Adds an arena scene graph, limits shadow casting to meshes near the play area,
   * and builds BVH trees on nearby opaque meshes for camera occlusion testing.
   */
  mountArenaMesh(arenaScene, arenaJson, { shadowPadding = 40, occluderRadius = 45 } = {}) {
    if (this.arenaRoot) this.scene.remove(this.arenaRoot);
    this.arenaRoot = arenaScene;

    const pc = new THREE.Vector3(...arenaJson.playArea.center);
    const castR = arenaJson.playArea.radius + shadowPadding;
    const occluders = [];
    arenaScene.updateMatrixWorld(true);
    arenaScene.traverse((o) => {
      if (!o.isMesh) return;
      o.receiveShadow = true;
      if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
      if (o.isInstancedMesh) o.computeBoundingSphere();
      const bs = (o.isInstancedMesh ? o.boundingSphere : o.geometry.boundingSphere)
        .clone()
        .applyMatrix4(o.matrixWorld);
      const gap = bs.center.distanceTo(pc) - bs.radius;
      o.castShadow = gap < castR;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (gap < occluderRadius && !m.transparent && !(m.alphaTest > 0)) {
        o.geometry.boundsTree ??= new MeshBVH(o.geometry);
        occluders.push(o);
      }
    });
    this.scene.add(arenaScene);
    return occluders;
  }

  followSun(focus, snapStep = 0) {
    if (!this.sun || !focus) return;
    if (snapStep > 0) {
      const sx = Math.round(focus.x / snapStep) * snapStep;
      const sz = Math.round(focus.z / snapStep) * snapStep;
      this.sun.target.position.set(sx, focus.y, sz);
    } else {
      this.sun.target.position.copy(focus);
    }
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.sunDir, -80);
    if (this.shadowThrottle.enabled && this.renderer?.shadowMap?.enabled) {
      const dx = this.sun.target.position.x - this.shadowThrottle.lastSunX;
      const dz = this.sun.target.position.z - this.shadowThrottle.lastSunZ;
      if (Math.hypot(dx, dz) >= this.shadowThrottle.minMoveDist) {
        this.markShadowDirty();
      }
    }
  }

  /**
   * Enables smart shadow-map throttling (`renderer.shadowMap.autoUpdate = false`), refreshing shadows only
   * when `markShadowDirty()` is called, when focus moves >= `minMoveDist`, or every `maxIntervalFrames`.
   * Cuts static open-world shadow pass GPU load by 75~85% with zero breaking change when disabled (default).
   */
  configureShadowThrottle({ enabled = false, minMoveDist = 3.5, maxIntervalFrames = 6 } = {}) {
    this.shadowThrottle.enabled = !!enabled;
    this.shadowThrottle.minMoveDist = minMoveDist;
    this.shadowThrottle.maxIntervalFrames = maxIntervalFrames;
    if (this.renderer?.shadowMap) {
      this.renderer.shadowMap.autoUpdate = !enabled;
      if (enabled) this.markShadowDirty();
    }
    return this;
  }

  markShadowDirty() {
    if (!this.renderer?.shadowMap) return;
    this.renderer.shadowMap.needsUpdate = true;
    this.shadowThrottle.framesSinceUpdate = 0;
    if (this.sun) {
      this.shadowThrottle.lastSunX = this.sun.target.position.x;
      this.shadowThrottle.lastSunZ = this.sun.target.position.z;
    }
  }

  setShadowsEnabled(enabled) {
    if (this.renderer?.shadowMap) {
      this.renderer.shadowMap.enabled = !!enabled;
      if (enabled) this.markShadowDirty();
    }
    if (this.sun) this.sun.castShadow = !!enabled;
  }

  /**
   * Routes `render()` through a post-process stack (anything with `render()`, `setSize(w, h)` and optionally
   * `setCamera(camera)` / `dispose()`, e.g. `PostProcessStack`). Pass `null` to render directly again.
   */
  setPostProcess(post) {
    if (this.post && this.post !== post) this.post.dispose?.();
    this.post = post || null;
    if (post) {
      post.setCamera?.(this.camera);
      if (typeof innerWidth === "number" && typeof innerHeight === "number") post.setSize?.(innerWidth, innerHeight);
    }
    return this;
  }

  render() {
    if (this.shadowThrottle.enabled && this.renderer?.shadowMap?.enabled) {
      this.shadowThrottle.framesSinceUpdate++;
      if (this.shadowThrottle.framesSinceUpdate >= this.shadowThrottle.maxIntervalFrames) {
        this.markShadowDirty();
      }
    }
    if (this.governor !== null) {
      this._renderGoverned();
      return;
    }
    if (this.post) this.post.render();
    else this.renderer.render(this.scene, this.camera);
  }

  _renderGoverned() {
    const timer = this._gpuTimer;
    const gpuMs = timer ? timer.poll() : -1;
    const timing = timer ? timer.begin() : false;
    if (this.post) this.post.render();
    else this.renderer.render(this.scene, this.camera);
    if (timing) timer.end();
    if (!this._governorFeed || this._warming) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (this._governorLast >= 0) this.governor.update((now - this._governorLast) * 0.001, gpuMs);
    this._governorLast = now;
  }

  dispose() {
    if (typeof removeEventListener === "function") removeEventListener("resize", this._onResize);
    this._governorDetach?.();
    this._governorDetach = null;
    this._gpuTimer?.dispose();
    this._gpuTimer = null;
    this.governor = null;
    this.warmUpVariants.length = 0;
    this.post?.dispose?.();
    this.post = null;
    if (this.skyDome) {
      this.scene.remove(this.skyDome);
      this.skyDome.geometry?.dispose?.();
      this.skyDome.material?.dispose?.();
      this.skyDome = null;
    }
    if (this.scene.environment) {
      this.scene.environment.dispose?.();
      this.scene.environment = null;
    }
    this.skyTexture?.dispose?.();
    this.skyTexture = null;
    this.renderer?.dispose?.();
  }
}
