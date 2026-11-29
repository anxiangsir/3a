// Shared "studio" look for the example pages: procedural sky + PMREM environment, matched fog, a contact-shadow
// ground, a key / rim / hemisphere light rig and an HDR post stack. Zero external assets; everything is baked
// procedurally through `bakeGradientSkyTexture` and `PostProcessStack` from 3a/3d.
//
// Usage (inside an example page; bare imports resolve through the page's import map):
//   import { createRenderer, applySky, addGround, addLights, createPost, autoResize } from "./shared/look.js";
//   const renderer = createRenderer({ exposure: 1.05 });
//   const sky = applySky(renderer, scene, "studio", { fog: { near: 18, far: 60 } });
//   addGround(scene, { radius: 40, preset: "studio" });
//   const lights = addLights(scene, { preset: "studio", shadowExtent: 12 });
//   const post = createPost(renderer, scene, camera, { bloom: { strength: 0.3 } });
//   autoResize(renderer, camera, post);
//   ... per frame: post.render();
import * as THREE from "three";
import { PostProcessStack, bakeGradientSkyTexture } from "3a/3d";

/**
 * Sky, fog and light colours per mood. Colours are sRGB hex; intensities are linear.
 * `glow` is the horizon band (sun below the horizon or city glow), `clouds` is a procedural cloud layer.
 */
export const LOOK_PRESETS = {
  // Dark blue-grey studio with a faint warm band at the horizon: neutral backdrop for algorithm labs.
  studio: {
    sky: { zenith: 0x070b14, horizon: 0x1c2638, ground: 0x05070b, glow: { color: 0xd98a4c, intensity: 0.22, height: 0.12 }, clouds: { coverage: 0.55, color: 0x202a3c, scale: 1.3, seed: 3.1 } },
    fog: 0x0a0f19,
    ground: { color: 0x151b26, grid: 0x2a3444, edge: 0x070a10 },
    key: { color: 0xfff1dc, intensity: 2.6, position: [6, 11, 5] },
    rim: { color: 0x7fb2ff, intensity: 1.1, position: [-8, 5, -7] },
    hemi: { sky: 0x6f85a8, ground: 0x1a1612, intensity: 0.65 },
    exposure: 1.05,
  },
  // Warm dusk: orange glow, violet zenith; good for fluids, soft bodies and fire.
  dusk: {
    sky: { zenith: 0x1a1230, horizon: 0x6d3a2c, ground: 0x0a0608, glow: { color: 0xff8a3c, intensity: 0.55, height: 0.16 }, clouds: { coverage: 0.6, color: 0x5a3340, scale: 1.5, seed: 7.4 } },
    fog: 0x2a1a22,
    ground: { color: 0x1f1a1e, grid: 0x3a2e34, edge: 0x0c0809 },
    key: { color: 0xffc08a, intensity: 3.0, position: [8, 7, 6] },
    rim: { color: 0x8a7bff, intensity: 1.2, position: [-7, 4, -8] },
    hemi: { sky: 0x7a5aa0, ground: 0x2a1410, intensity: 0.6 },
    exposure: 1.0,
  },
  // Soft overcast daylight: even light, visible shadows, no colour cast; good for geometry and acceleration demos.
  overcast: {
    sky: { zenith: 0x5d6b7c, horizon: 0xb7bfc9, ground: 0x3a3f46, clouds: { coverage: 0.8, color: 0x8d97a3, scale: 1.1, seed: 1.7 } },
    fog: 0x9aa4af,
    ground: { color: 0x6b7078, grid: 0x8a9099, edge: 0x4c5158 },
    key: { color: 0xffffff, intensity: 2.2, position: [5, 12, 4] },
    rim: { color: 0xdfe8ff, intensity: 0.6, position: [-8, 6, -6] },
    hemi: { sky: 0xb7bfc9, ground: 0x3a3f46, intensity: 0.9 },
    exposure: 1.0,
  },
  // Moonlit night with a cold key and warm rim: for emissive effects, lightning, glints.
  night: {
    sky: { zenith: 0x02030a, horizon: 0x0f1a2e, ground: 0x020305, glow: { color: 0x3b6fd6, intensity: 0.25, height: 0.14 }, clouds: { coverage: 0.5, color: 0x101a2c, scale: 1.4, seed: 8.2 } },
    fog: 0x070b14,
    ground: { color: 0x0e121a, grid: 0x1e2838, edge: 0x04060a },
    key: { color: 0x9cc0ff, intensity: 1.8, position: [-6, 12, -5] },
    rim: { color: 0xff8a4c, intensity: 1.4, position: [8, 4, 7] },
    hemi: { sky: 0x2a3a5c, ground: 0x0a0806, intensity: 0.5 },
    exposure: 1.1,
  },
};

const resolvePreset = (p) => (typeof p === "string" ? LOOK_PRESETS[p] || LOOK_PRESETS.studio : { ...LOOK_PRESETS.studio, ...(p || {}) });

/** ACES tone mapping, sRGB output, soft shadows and a DPR cap. `exposure` defaults to the preset's value. */
export function createRenderer({ preset = "studio", antialias = true, maxDpr = 2, exposure = null, shadows = true, container = null, ...rendererOptions } = {}) {
  const p = resolvePreset(preset);
  const renderer = new THREE.WebGLRenderer({ antialias, powerPreference: "high-performance", ...rendererOptions });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, maxDpr));
  renderer.setSize(innerWidth, innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = exposure ?? p.exposure ?? 1;
  renderer.shadowMap.enabled = shadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  (container || document.getElementById("app") || document.body).appendChild(renderer.domElement);
  return renderer;
}

/**
 * Bakes the preset's gradient sky, sets it as `scene.background`, filters it into a PMREM `scene.environment`
 * and adds fog in the horizon colour. `fog` is `{ near, far }`, `{ density }` or `false`.
 * Pass `environment: false` where image-based lighting would mask what the page measures (e.g. probe GI).
 */
export function applySky(renderer, scene, preset = "studio", { background = true, environment = true, environmentIntensity = 1, fog = { near: 20, far: 80 }, size = 256 } = {}) {
  const p = resolvePreset(preset);
  const skyTexture = bakeGradientSkyTexture(p.sky, { width: size, height: size / 2 });
  let envTexture = null;
  if (background) scene.background = skyTexture;
  if (environment) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    envTexture = pmrem.fromEquirectangular(skyTexture).texture;
    pmrem.dispose();
    scene.environment = envTexture;
    scene.environmentIntensity = environmentIntensity;
  }
  if (fog) {
    scene.fog = fog.density ? new THREE.FogExp2(p.fog, fog.density) : new THREE.Fog(p.fog, fog.near ?? 20, fog.far ?? 80);
  }
  return {
    skyTexture,
    envTexture,
    fogColor: new THREE.Color(p.fog),
    dispose() {
      skyTexture.dispose();
      envTexture?.dispose();
    },
  };
}

/**
 * A ground disc that fades into the fog colour at the edge (so there is no hard horizon line) with a fine grid,
 * receiving shadows. Returns the mesh; `y` places it just under the content to avoid z-fighting.
 * `material.color` carries the base colour and the texture is baked relative to white, so ray tracers that read
 * only `material.color` (GpuSceneBVH) see the same albedo as the rasterizer.
 */
export function addGround(scene, { preset = "studio", radius = 40, y = 0, grid = true, gridSpacing = 1, receiveShadow = true, roughness = 0.92, metalness = 0.02 } = {}) {
  const p = resolvePreset(preset);
  const g = p.ground;
  const base = new THREE.Color(g.color), line = new THREE.Color(g.grid), edge = new THREE.Color(g.edge);
  // Per-channel peak of the ground colours becomes the material colour; the texture holds ratios in [0, 1].
  const peak = new THREE.Color(Math.max(base.r, line.r, 1e-3), Math.max(base.g, line.g, 1e-3), Math.max(base.b, line.b, 1e-3));
  const relative = (c) => new THREE.Color(c.r / peak.r, c.g / peak.g, c.b / peak.b);
  const tex = groundTexture(relative(base), relative(line), relative(edge), grid, 1024, radius / gridSpacing);
  const mesh = new THREE.Mesh(
    new THREE.CircleGeometry(radius, 96).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: peak, map: tex, roughness, metalness }),
  );
  mesh.position.y = y;
  mesh.receiveShadow = receiveShadow;
  mesh.userData.skipWarmUp = true;
  scene.add(mesh);
  return mesh;
}

function groundTexture(color, gridColor, edgeColor, grid, size, cells) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  const base = new THREE.Color(color), edge = new THREE.Color(edgeColor), line = new THREE.Color(gridColor);
  const rg = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  rg.addColorStop(0, `#${base.getHexString()}`);
  rg.addColorStop(0.55, `#${base.clone().lerp(edge, 0.35).getHexString()}`);
  rg.addColorStop(1, `#${edge.getHexString()}`);
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, size, size);
  if (grid) {
    // The disc has diameter 2 * radius, so `2 * cells` grid cells span the texture. Lines fade with the gradient.
    const step = size / (2 * cells);
    ctx.lineWidth = Math.max(1, size / 1024);
    for (let i = 0; i <= 2 * cells; i++) {
      const x = Math.round(i * step) + 0.5;
      const major = i % 5 === 0;
      ctx.strokeStyle = `rgba(${Math.round(line.r * 255)}, ${Math.round(line.g * 255)}, ${Math.round(line.b * 255)}, ${major ? 0.55 : 0.28})`;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, x); ctx.lineTo(size, x); ctx.stroke();
    }
    // Re-apply the radial fade over the lines so the grid disappears towards the edge.
    const fade = ctx.createRadialGradient(size / 2, size / 2, size * 0.2, size / 2, size / 2, size / 2);
    fade.addColorStop(0, "rgba(0,0,0,0)");
    fade.addColorStop(1, `#${edge.getHexString()}`);
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Key light with a shadow camera of `shadowExtent` half-size around `target`, a rim light and a hemisphere light.
 * Returns `{ key, rim, hemi }` so pages can animate or re-aim them.
 */
export function addLights(scene, { preset = "studio", shadowExtent = 12, shadowMapSize = 2048, target = [0, 0, 0], keyIntensity = null, castShadow = true, scale = 1 } = {}) {
  const p = resolvePreset(preset);
  const key = new THREE.DirectionalLight(p.key.color, keyIntensity ?? p.key.intensity);
  key.position.set(p.key.position[0] * scale, p.key.position[1] * scale, p.key.position[2] * scale);
  key.target.position.set(...target);
  key.castShadow = castShadow;
  key.shadow.mapSize.set(shadowMapSize, shadowMapSize);
  Object.assign(key.shadow.camera, { left: -shadowExtent, right: shadowExtent, top: shadowExtent, bottom: -shadowExtent, near: 0.5, far: Math.max(50, shadowExtent * 6) * scale });
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02 * scale;
  key.shadow.radius = 4;
  scene.add(key, key.target);

  const rim = new THREE.DirectionalLight(p.rim.color, p.rim.intensity);
  rim.position.set(p.rim.position[0] * scale, p.rim.position[1] * scale, p.rim.position[2] * scale);
  scene.add(rim);

  const hemi = new THREE.HemisphereLight(p.hemi.sky, p.hemi.ground, p.hemi.intensity);
  scene.add(hemi);
  return { key, rim, hemi };
}

/**
 * HDR post stack: MSAA half-float target, optional GTAO, selective bloom, vignette, tone mapping and sRGB output.
 * On GPUs without renderable float targets `PostProcessStack` silently drops GTAO and bloom.
 */
export function createPost(renderer, scene, camera, { bloom = { strength: 0.32, radius: 0.5, threshold: 1.0 }, vignette = 0.28, gtao = null, samples = 2, scenePass = null } = {}) {
  return new PostProcessStack(renderer, scene, camera, {
    width: innerWidth,
    height: innerHeight,
    samples,
    gtao,
    bloom,
    vignette,
    scenePass,
  });
}

/** Window-resize handler for renderer, camera and (optionally) the post stack. Returns a function that removes it. */
export function autoResize(renderer, camera, post = null, onResize = null) {
  const handler = () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    post?.setSize(innerWidth, innerHeight);
    onResize?.(innerWidth, innerHeight);
  };
  addEventListener("resize", handler);
  return () => removeEventListener("resize", handler);
}

/** Marks every mesh under `root` as casting and receiving shadows (skips points, lines and sprites). */
export function enableShadows(root, { cast = true, receive = true } = {}) {
  root.traverse((o) => {
    if (o.isMesh || o.isSkinnedMesh || o.isInstancedMesh) {
      o.castShadow = cast;
      o.receiveShadow = receive;
    }
  });
  return root;
}
